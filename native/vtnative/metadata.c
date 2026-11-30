/*
 * File metadata Node.js cannot see, all on libuv worker threads (slow volumes never block):
 *
 *   copyXattrs(from, to) → Promise<boolean>
 *     For saving through a temp file: copies every extended attribute of `from` onto `to`
 *     (copyfile(3) COPYFILE_XATTR: Finder tags and comments, quarantine, resource forks, …) and
 *     resolves true. When `from` carries an access control list it copies nothing and resolves
 *     false: a replacement cannot take over an ACL safely (one that denies "delete" would also
 *     forbid the swap), so the caller writes such a file in place instead.
 *
 *   copyMetadata(from, to) → Promise<void>
 *     For copies (like Finder): the extended attributes and ACL of `from` onto `to`
 *     (COPYFILE_ACL | COPYFILE_XATTR), never through a symlink at `to`. Mode, dates and the BSD
 *     flags a copy may carry are set by the caller.
 *
 *   setXattr(path, name, value) → Promise<void>
 *     Sets one extended attribute (not through a symlink), e.g. `com.apple.quarantine` on a
 *     downloaded file.
 *
 *   fileFlags(path) → number, setFileFlags(fd, flags)
 *     The BSD file flags (st_flags: hidden, nodump, uchg, …) of `path`, links followed (stat(2)),
 *     and fchflags(2) on an open file. One syscall each, synchronous; which flags a save may
 *     carry over is decided by the caller.
 *
 *   renameExclusive(from, to)
 *     renamex_np(2) with RENAME_EXCL: rename that fails with EEXIST instead of replacing
 *     anything (not even an empty folder) at `to`; ENOTSUP on volumes without support.
 */
#include <node_api.h>

#include <copyfile.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/stat.h>
#include <sys/xattr.h>
#include <unistd.h>

typedef enum { COPY_XATTRS, COPY_METADATA, SET_XATTR } Operation;

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  Operation operation;
  char *from; /* SET_XATTR: the path */
  char *to;   /* SET_XATTR: the attribute name */
  char *value;
  int copied;
  int error; /* errno, 0 on success */
} MetadataJob;

static int has_acl(const char *path) {
  acl_t acl = acl_get_file(path, ACL_TYPE_EXTENDED);
  if (acl == NULL) return 0;
  acl_entry_t entry;
  int found = acl_get_entry(acl, ACL_FIRST_ENTRY, &entry) == 0;
  acl_free(acl);
  return found;
}

static void Execute(napi_env env, void *data) {
  (void)env;
  MetadataJob *job = data;
  int result = 0;
  switch (job->operation) {
    case COPY_XATTRS:
      if (has_acl(job->from)) return;
      result = copyfile(job->from, job->to, NULL, COPYFILE_XATTR);
      job->copied = result == 0;
      break;
    case COPY_METADATA:
      result = copyfile(job->from, job->to, NULL, COPYFILE_ACL | COPYFILE_XATTR | COPYFILE_NOFOLLOW);
      break;
    case SET_XATTR:
      result = setxattr(job->from, job->to, job->value, strlen(job->value), 0, XATTR_NOFOLLOW);
      break;
  }
  if (result != 0) job->error = errno != 0 ? errno : EIO;
}

static const char *errno_code(int error) {
  switch (error) {
    case ENOENT:
      return "ENOENT";
    case EACCES:
      return "EACCES";
    case EPERM:
      return "EPERM";
    case ENOTSUP:
      return "ENOTSUP";
    case ENOSPC:
      return "ENOSPC";
    case ENOTDIR:
      return "ENOTDIR";
    case ELOOP:
      return "ELOOP";
    case EBADF:
      return "EBADF";
    case EINVAL:
      return "EINVAL";
    case EEXIST:
      return "EEXIST";
    case ENOTEMPTY:
      return "ENOTEMPTY";
    case EISDIR:
      return "EISDIR";
    case EXDEV:
      return "EXDEV";
    case EROFS:
      return "EROFS";
    default:
      return "EIO";
  }
}

static void Complete(napi_env env, napi_status status, void *data) {
  MetadataJob *job = data;
  napi_value value;
  if (status == napi_ok && job->error == 0) {
    if (job->operation == COPY_XATTRS)
      napi_get_boolean(env, job->copied != 0, &value);
    else
      napi_get_undefined(env, &value);
    napi_resolve_deferred(env, job->deferred, value);
  } else {
    napi_value code;
    napi_value message;
    int error = job->error != 0 ? job->error : EIO;
    napi_create_string_utf8(env, errno_code(error), NAPI_AUTO_LENGTH, &code);
    napi_create_string_utf8(env, strerror(error), NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, code, message, &value);
    napi_reject_deferred(env, job->deferred, value);
  }
  napi_delete_async_work(env, job->work);
  free(job->from);
  free(job->to);
  free(job->value);
  free(job);
}

/* A non-empty string argument as a fresh C string, or NULL (a TypeError is pending then). */
static char *string_arg(napi_env env, napi_value value, int absolute) {
  napi_valuetype type;
  size_t length = 0;
  if (napi_typeof(env, value, &type) != napi_ok || type != napi_string ||
      napi_get_value_string_utf8(env, value, NULL, 0, &length) != napi_ok || length == 0) {
    napi_throw_type_error(env, NULL, "expected a non-empty string");
    return NULL;
  }
  char *text = malloc(length + 1);
  if (!text) {
    napi_throw_error(env, "ENOMEM", "out of memory");
    return NULL;
  }
  napi_get_value_string_utf8(env, value, text, length + 1, &length);
  if (strlen(text) != length || (absolute && text[0] != '/')) {
    free(text);
    napi_throw_type_error(env, NULL, absolute ? "expected an absolute path" : "unexpected NUL");
    return NULL;
  }
  return text;
}

static napi_value queue(napi_env env, napi_callback_info info, Operation operation) {
  size_t argc = 3;
  napi_value argv[3];
  size_t wanted = operation == SET_XATTR ? 3 : 2;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < wanted) {
    napi_throw_type_error(env, NULL, "missing arguments");
    return NULL;
  }
  char *first = string_arg(env, argv[0], 1);
  if (!first) return NULL;
  char *second = string_arg(env, argv[1], operation != SET_XATTR);
  if (!second) {
    free(first);
    return NULL;
  }
  char *value = NULL;
  if (operation == SET_XATTR) {
    value = string_arg(env, argv[2], 0);
    if (!value) {
      free(first);
      free(second);
      return NULL;
    }
  }
  MetadataJob *job = calloc(1, sizeof(MetadataJob));
  if (!job) {
    free(first);
    free(second);
    free(value);
    napi_throw_error(env, "ENOMEM", "out of memory");
    return NULL;
  }
  job->operation = operation;
  job->from = first;
  job->to = second;
  job->value = value;
  napi_value promise;
  napi_value name;
  napi_create_promise(env, &job->deferred, &promise);
  napi_create_string_utf8(env, "vtnative.metadata", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, Execute, Complete, job, &job->work);
  napi_queue_async_work(env, job->work);
  return promise;
}

napi_value CopyXattrs(napi_env env, napi_callback_info info) {
  return queue(env, info, COPY_XATTRS);
}

napi_value CopyMetadata(napi_env env, napi_callback_info info) {
  return queue(env, info, COPY_METADATA);
}

napi_value SetXattr(napi_env env, napi_callback_info info) {
  return queue(env, info, SET_XATTR);
}

static void throw_errno(napi_env env, int error) {
  napi_throw_error(env, errno_code(error), strerror(error));
}

napi_value FileFlags(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
    napi_throw_type_error(env, NULL, "expected one path argument");
    return NULL;
  }
  char *path = string_arg(env, argv[0], 1);
  if (!path) return NULL;
  struct stat st;
  int failed = stat(path, &st) != 0;
  int error = errno;
  free(path);
  if (failed) {
    throw_errno(env, error);
    return NULL;
  }
  napi_value result;
  napi_create_uint32(env, (uint32_t)st.st_flags, &result);
  return result;
}

napi_value SetFileFlags(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_valuetype fd_type;
  napi_valuetype flags_type;
  int32_t fd;
  uint32_t flags;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2 ||
      napi_typeof(env, argv[0], &fd_type) != napi_ok || fd_type != napi_number ||
      napi_typeof(env, argv[1], &flags_type) != napi_ok || flags_type != napi_number ||
      napi_get_value_int32(env, argv[0], &fd) != napi_ok || fd < 0 ||
      napi_get_value_uint32(env, argv[1], &flags) != napi_ok) {
    napi_throw_type_error(env, NULL, "expected a file descriptor and a flags number");
    return NULL;
  }
  if (fchflags(fd, flags) != 0) {
    throw_errno(env, errno);
    return NULL;
  }
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

napi_value RenameExclusive(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2) {
    napi_throw_type_error(env, NULL, "expected two path arguments");
    return NULL;
  }
  char *from = string_arg(env, argv[0], 1);
  if (!from) return NULL;
  char *to = string_arg(env, argv[1], 1);
  if (!to) {
    free(from);
    return NULL;
  }
  int failed = renamex_np(from, to, RENAME_EXCL) != 0;
  int error = errno;
  free(from);
  free(to);
  if (failed) {
    throw_errno(env, error);
    return NULL;
  }
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

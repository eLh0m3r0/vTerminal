/*
 * vtnative — the few macOS syscalls Node.js does not expose.
 *
 *   peerUid(fd)        effective uid of the peer of a connected unix socket (getpeereid)
 *   processCwd(pid)    current working directory of a process (proc_pidinfo), or null
 *   foregroundPgid(fd) foreground process group of the terminal behind fd (tcgetpgrp), or null
 *   physFootprint(pid) physical footprint in bytes, as Activity Monitor's Memory column
 *                      (proc_pid_rusage), or null (another user's process, or gone)
 *   trashItem(path)    moves to the Trash, returns where it went (trash.m, Foundation)
 *   copyXattrs(a, b)   extended attributes of a onto b, unless a has an ACL (metadata.c)
 *   copyMetadata(a, b) xattrs and ACL of a onto b, for copies like Finder's (metadata.c)
 *   setXattr(p, n, v)  one extended attribute, e.g. quarantine on a download (metadata.c)
 *   fileFlags(path)    BSD file flags (st_flags) of a path, links followed (metadata.c)
 *   setFileFlags(fd, f) sets the BSD file flags of an open file (fchflags, metadata.c)
 *   renameExclusive(a, b) rename that never replaces b (renamex_np RENAME_EXCL, metadata.c)
 *   addedTimes(path)   when each entry of a folder was added to it (getattrlistbulk, addedtimes.c)
 *
 * Node-API only, so one binary loads in plain Node and in Electron (ELECTRON_RUN_AS_NODE).
 */
#include <node_api.h>

#include <errno.h>
#include <libproc.h>
#include <string.h>
#include <sys/proc_info.h>
#include <sys/resource.h>
#include <sys/types.h>
#include <unistd.h>

static int read_int_arg(napi_env env, napi_callback_info info, int32_t *out) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
    napi_throw_type_error(env, NULL, "expected one integer argument");
    return 0;
  }
  napi_valuetype type;
  if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_number ||
      napi_get_value_int32(env, argv[0], out) != napi_ok || *out < 0) {
    napi_throw_type_error(env, NULL, "expected a non-negative integer");
    return 0;
  }
  return 1;
}

static napi_value null_value(napi_env env) {
  napi_value result;
  napi_get_null(env, &result);
  return result;
}

static napi_value PeerUid(napi_env env, napi_callback_info info) {
  int32_t fd;
  if (!read_int_arg(env, info, &fd)) return NULL;
  uid_t uid;
  gid_t gid;
  if (getpeereid(fd, &uid, &gid) != 0) {
    napi_throw_error(env, "EPEERCRED", strerror(errno));
    return NULL;
  }
  napi_value result;
  napi_create_uint32(env, (uint32_t)uid, &result);
  return result;
}

static napi_value ProcessCwd(napi_env env, napi_callback_info info) {
  int32_t pid;
  if (!read_int_arg(env, info, &pid)) return NULL;
  struct proc_vnodepathinfo vpi;
  int size = proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, &vpi, sizeof(vpi));
  if (size != (int)sizeof(vpi) || vpi.pvi_cdir.vip_path[0] == '\0') return null_value(env);
  napi_value result;
  napi_create_string_utf8(env, vpi.pvi_cdir.vip_path, NAPI_AUTO_LENGTH, &result);
  return result;
}

static napi_value PhysFootprint(napi_env env, napi_callback_info info) {
  int32_t pid;
  if (!read_int_arg(env, info, &pid)) return NULL;
  struct rusage_info_v4 ri;
  if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&ri) != 0) return null_value(env);
  napi_value result;
  napi_create_double(env, (double)ri.ri_phys_footprint, &result);
  return result;
}

static napi_value ForegroundPgid(napi_env env, napi_callback_info info) {
  int32_t fd;
  if (!read_int_arg(env, info, &fd)) return NULL;
  pid_t pgid = tcgetpgrp(fd);
  if (pgid <= 0) return null_value(env);
  napi_value result;
  napi_create_int32(env, (int32_t)pgid, &result);
  return result;
}

static void export_fn(napi_env env, napi_value exports, const char *name, napi_callback cb) {
  napi_value fn;
  napi_create_function(env, name, NAPI_AUTO_LENGTH, cb, NULL, &fn);
  napi_set_named_property(env, exports, name, fn);
}

napi_value TrashItem(napi_env env, napi_callback_info info);
napi_value CopyXattrs(napi_env env, napi_callback_info info);
napi_value CopyMetadata(napi_env env, napi_callback_info info);
napi_value SetXattr(napi_env env, napi_callback_info info);
napi_value FileFlags(napi_env env, napi_callback_info info);
napi_value SetFileFlags(napi_env env, napi_callback_info info);
napi_value RenameExclusive(napi_env env, napi_callback_info info);
napi_value AddedTimes(napi_env env, napi_callback_info info);

NAPI_MODULE_INIT() {
  export_fn(env, exports, "peerUid", PeerUid);
  export_fn(env, exports, "processCwd", ProcessCwd);
  export_fn(env, exports, "foregroundPgid", ForegroundPgid);
  export_fn(env, exports, "trashItem", TrashItem);
  export_fn(env, exports, "copyXattrs", CopyXattrs);
  export_fn(env, exports, "copyMetadata", CopyMetadata);
  export_fn(env, exports, "setXattr", SetXattr);
  export_fn(env, exports, "fileFlags", FileFlags);
  export_fn(env, exports, "setFileFlags", SetFileFlags);
  export_fn(env, exports, "physFootprint", PhysFootprint);
  export_fn(env, exports, "renameExclusive", RenameExclusive);
  export_fn(env, exports, "addedTimes", AddedTimes);
  return exports;
}

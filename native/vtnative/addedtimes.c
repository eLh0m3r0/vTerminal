/*
 * When the entries of a folder were added to it — Finder's "Date Added", which stat(2) does not
 * report — for the whole folder in a few syscalls, on a libuv worker thread:
 *
 *   addedTimes(path) → Promise<[names: string[], times: number[]]>
 *     The folder's entries (getattrlistbulk(2), links not followed: a symlink has its own date)
 *     and their added times in milliseconds, in matching order. Entries whose volume keeps no
 *     such date (exFAT, most network volumes) are left out; the caller falls back for those.
 *     Two arrays rather than an object, so no file name can collide with a property.
 *     Rejects with an errno code when the folder cannot be read.
 */
#include <node_api.h>

#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/attr.h>
#include <time.h>
#include <unistd.h>

#include "common.h"

#define BUFFER_SIZE (256 * 1024)

typedef struct {
  char *name;
  double ms;
} AddedTime;

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  char *path;
  AddedTime *items;
  size_t count;
  size_t capacity;
  int error; /* errno, 0 on success */
} AddedTimesJob;

static int push(AddedTimesJob *job, const char *name, double ms) {
  if (job->count == job->capacity) {
    size_t capacity = job->capacity == 0 ? 256 : job->capacity * 2;
    AddedTime *items = realloc(job->items, capacity * sizeof(AddedTime));
    if (!items) return 0;
    job->items = items;
    job->capacity = capacity;
  }
  char *copy = strdup(name);
  if (!copy) return 0;
  job->items[job->count++] = (AddedTime){copy, ms};
  return 1;
}

/* One entry: length, returned attributes, then only what was returned, in this order. */
static int read_entry(AddedTimesJob *job, const char *entry) {
  const char *field = entry + sizeof(uint32_t);
  attribute_set_t returned;
  memcpy(&returned, field, sizeof(returned));
  field += sizeof(returned);
  if (returned.commonattr & ATTR_CMN_ERROR) {
    uint32_t error;
    memcpy(&error, field, sizeof(error));
    field += sizeof(error);
    if (error != 0) return 1; /* this entry only: left out */
  }
  if (!(returned.commonattr & ATTR_CMN_NAME)) return 1;
  attrreference_t reference;
  memcpy(&reference, field, sizeof(reference));
  const char *name = field + reference.attr_dataoffset;
  field += sizeof(reference);
  if (!(returned.commonattr & ATTR_CMN_ADDEDTIME)) return 1;
  struct timespec added;
  memcpy(&added, field, sizeof(added));
  if (added.tv_sec <= 0) return 1; /* never recorded */
  return push(job, name, (double)added.tv_sec * 1000.0 + (double)(added.tv_nsec / 1000000));
}

static void Execute(napi_env env, void *data) {
  (void)env;
  AddedTimesJob *job = data;
  char *buffer = malloc(BUFFER_SIZE);
  if (!buffer) {
    job->error = ENOMEM;
    return;
  }
  int fd = open(job->path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (fd < 0) {
    job->error = errno;
    free(buffer);
    return;
  }
  struct attrlist wanted;
  memset(&wanted, 0, sizeof(wanted));
  wanted.bitmapcount = ATTR_BIT_MAP_COUNT;
  wanted.commonattr =
      ATTR_CMN_RETURNED_ATTRS | ATTR_CMN_NAME | ATTR_CMN_ERROR | ATTR_CMN_ADDEDTIME;
  for (;;) {
    int count = getattrlistbulk(fd, &wanted, buffer, BUFFER_SIZE, 0);
    if (count < 0 && errno == EINTR) continue;
    if (count < 0) job->error = errno;
    if (count <= 0) break;
    const char *entry = buffer;
    for (int i = 0; i < count && job->error == 0; i += 1) {
      uint32_t length;
      memcpy(&length, entry, sizeof(length));
      if (!read_entry(job, entry)) job->error = ENOMEM;
      entry += length;
    }
    if (job->error != 0) break;
  }
  close(fd);
  free(buffer);
}

static void Complete(napi_env env, napi_status status, void *data) {
  AddedTimesJob *job = data;
  napi_value value;
  if (status == napi_ok && job->error == 0) {
    napi_value names;
    napi_value times;
    napi_create_array_with_length(env, job->count, &names);
    napi_create_array_with_length(env, job->count, &times);
    for (size_t i = 0; i < job->count; i += 1) {
      napi_value item;
      napi_create_string_utf8(env, job->items[i].name, NAPI_AUTO_LENGTH, &item);
      napi_set_element(env, names, (uint32_t)i, item);
      napi_create_double(env, job->items[i].ms, &item);
      napi_set_element(env, times, (uint32_t)i, item);
    }
    napi_create_array_with_length(env, 2, &value);
    napi_set_element(env, value, 0, names);
    napi_set_element(env, value, 1, times);
    napi_resolve_deferred(env, job->deferred, value);
  } else {
    int error = job->error != 0 ? job->error : EIO;
    napi_value code;
    napi_value message;
    napi_create_string_utf8(env, errno_code(error), NAPI_AUTO_LENGTH, &code);
    napi_create_string_utf8(env, strerror(error), NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, code, message, &value);
    napi_reject_deferred(env, job->deferred, value);
  }
  napi_delete_async_work(env, job->work);
  for (size_t i = 0; i < job->count; i += 1) free(job->items[i].name);
  free(job->items);
  free(job->path);
  free(job);
}

napi_value AddedTimes(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
    napi_throw_type_error(env, NULL, "expected one path argument");
    return NULL;
  }
  char *path = string_arg(env, argv[0], 1);
  if (!path) return NULL;
  AddedTimesJob *job = calloc(1, sizeof(AddedTimesJob));
  if (!job) {
    free(path);
    napi_throw_error(env, "ENOMEM", "out of memory");
    return NULL;
  }
  job->path = path;
  napi_value promise;
  napi_value name;
  napi_create_promise(env, &job->deferred, &promise);
  napi_create_string_utf8(env, "vtnative.addedTimes", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, Execute, Complete, job, &job->work);
  napi_queue_async_work(env, job->work);
  return promise;
}

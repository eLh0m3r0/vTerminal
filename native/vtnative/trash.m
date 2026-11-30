/*
 * trashItem(path) → Promise<resulting path in the Trash | null>, via
 * -[NSFileManager trashItemAtURL:resultingItemURL:error:] (the Finder's semantics: per-volume
 * Trash, name collisions resolved, "Put Back" works). Electron's shell.trashItem does not report
 * where the item went, which an Undo needs. Runs on a libuv worker thread (a file manager per
 * call, as Foundation requires off the main thread), so a slow volume never blocks the caller.
 */
#import <Foundation/Foundation.h>
#include <node_api.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  char *path;
  char *resulting; /* NULL: the Trash did not say where the item went */
  char *error;     /* NULL on success */
  const char *code;
} TrashJob;

static char *copy_string(const char *text) {
  return text ? strdup(text) : NULL;
}

static void Execute(napi_env env, void *data) {
  (void)env;
  TrashJob *job = data;
  @autoreleasepool {
    NSFileManager *files = [[NSFileManager alloc] init];
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:job->path]];
    NSURL *resulting = nil;
    NSError *error = nil;
    if ([files trashItemAtURL:url resultingItemURL:&resulting error:&error]) {
      if (resulting != nil && resulting.path != nil)
        job->resulting = copy_string(resulting.path.fileSystemRepresentation);
      return;
    }
    job->code = error.code == NSFileNoSuchFileError           ? "ENOENT"
                : error.code == NSFileWriteNoPermissionError ? "EACCES"
                                                             : "ETRASH";
    job->error = copy_string(error.localizedDescription.UTF8String ?: "cannot move to the Trash");
  }
}

static void Complete(napi_env env, napi_status status, void *data) {
  TrashJob *job = data;
  napi_value value;
  if (status == napi_ok && job->error == NULL) {
    if (job->resulting)
      napi_create_string_utf8(env, job->resulting, NAPI_AUTO_LENGTH, &value);
    else
      napi_get_null(env, &value);
    napi_resolve_deferred(env, job->deferred, value);
  } else {
    napi_value code;
    napi_value message;
    napi_create_string_utf8(env, job->code ? job->code : "ETRASH", NAPI_AUTO_LENGTH, &code);
    napi_create_string_utf8(env, job->error ? job->error : "cannot move to the Trash",
                            NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, code, message, &value);
    napi_reject_deferred(env, job->deferred, value);
  }
  napi_delete_async_work(env, job->work);
  free(job->path);
  free(job->resulting);
  free(job->error);
  free(job);
}

napi_value TrashItem(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_valuetype type;
  size_t length = 0;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1 ||
      napi_typeof(env, argv[0], &type) != napi_ok || type != napi_string ||
      napi_get_value_string_utf8(env, argv[0], NULL, 0, &length) != napi_ok || length == 0) {
    napi_throw_type_error(env, NULL, "expected a non-empty path string");
    return NULL;
  }
  char *path = malloc(length + 1);
  if (!path) {
    napi_throw_error(env, "ENOMEM", "out of memory");
    return NULL;
  }
  napi_get_value_string_utf8(env, argv[0], path, length + 1, &length);
  if (path[0] != '/' || strlen(path) != length) {
    free(path);
    napi_throw_type_error(env, NULL, "expected an absolute path");
    return NULL;
  }
  TrashJob *job = calloc(1, sizeof(TrashJob));
  if (!job) {
    free(path);
    napi_throw_error(env, "ENOMEM", "out of memory");
    return NULL;
  }
  job->path = path;
  napi_value promise;
  napi_value name;
  napi_create_promise(env, &job->deferred, &promise);
  napi_create_string_utf8(env, "vtnative.trashItem", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, Execute, Complete, job, &job->work);
  napi_queue_async_work(env, job->work);
  return promise;
}

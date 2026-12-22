/* Shared by the addon's file functions (defined in metadata.c). */
#ifndef VTNATIVE_COMMON_H
#define VTNATIVE_COMMON_H

#include <node_api.h>

/* The Node.js-style code ("ENOENT") of an errno; "EIO" for the ones nobody tells apart. */
const char *errno_code(int error);

/* A non-empty string argument as a fresh C string, or NULL (a TypeError is pending then). */
char *string_arg(napi_env env, napi_value value, int absolute);

#endif

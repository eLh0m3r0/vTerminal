{
  "targets": [
    {
      "target_name": "vtnative",
      "sources": ["vtnative.c", "trash.m", "metadata.c", "addedtimes.c"],
      "cflags": ["-Wall", "-Wextra", "-Werror"],
      "xcode_settings": {
        "MACOSX_DEPLOYMENT_TARGET": "14.0",
        "OTHER_CFLAGS": ["-Wall", "-Wextra", "-Werror", "-fobjc-arc"]
      },
      "link_settings": { "libraries": ["$(SDKROOT)/System/Library/Frameworks/Foundation.framework"] }
    }
  ]
}

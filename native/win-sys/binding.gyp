{
  "targets": [
    {
      "target_name": "win_sys",
      "sources": ["win_sys.cc"],
      "libraries": ["-ladvapi32.lib"],
      "defines": ["UNICODE", "_UNICODE", "NAPI_VERSION=8"],
      "msvs_settings": {
        "VCCLCompilerTool": {
          "ExceptionHandling": 1,
          "SpectreMitigation": "false",
          "AdditionalOptions": ["/EHsc"]
        }
      }
    }
  ]
}

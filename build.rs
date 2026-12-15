fn main() {
    assert!(
        std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "macos",
        "Wingsuit receivers require macOS"
    );
    for file in ["audio.c", "skydive.m"] {
        println!("cargo:rerun-if-changed={file}");
    }
    cc::Build::new().file("audio.c").compile("audio");
    cc::Build::new()
        .file("skydive.m")
        .flag("-fobjc-arc")
        .compile("skydive");
    for framework in ["AppKit", "AudioToolbox", "CoreAudio", "CoreFoundation"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}

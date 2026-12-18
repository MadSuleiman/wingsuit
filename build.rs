fn main() {
    assert!(
        std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "macos",
        "Wingsuit receivers require macOS"
    );
    println!("cargo:rustc-check-cfg=cfg(has_controls)");
    for file in [
        "controls/Info.plist",
        "controls/controls.m",
        "scripts/controls.sh",
    ] {
        println!("cargo:rerun-if-changed={file}");
    }
    let sdk = std::process::Command::new("xcrun")
        .arg("--show-sdk-version")
        .output()
        .unwrap();
    let sdk = String::from_utf8(sdk.stdout).unwrap();
    let mut v = sdk
        .trim()
        .split('.')
        .map(|s| s.parse::<u32>().unwrap_or_default());
    if (v.next().unwrap_or(0), v.next().unwrap_or(0)) >= (27, 3) {
        assert!(
            std::process::Command::new("/bin/bash")
                .arg("scripts/controls.sh")
                .arg(std::env::var_os("OUT_DIR").unwrap())
                .status()
                .unwrap()
                .success()
        );
        println!("cargo:rustc-cfg=has_controls");
    }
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

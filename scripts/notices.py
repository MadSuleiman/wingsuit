"""Collect distribution notices from the locked Mac dependency sources."""
import json
import sys
from pathlib import Path

packages = json.loads(Path(sys.argv[1]).read_text())["packages"]
for package in sorted(packages, key=lambda p: (p["name"], p["version"])):
    if not package["source"]:
        continue
    root = Path(package["manifest_path"]).parent
    licenses = sorted(p for p in root.iterdir() if p.is_file()
                      and p.name.upper().startswith(("LICENSE", "COPYING", "NOTICE")))
    if not licenses:
        raise RuntimeError(f"Check licensing for {package['name']}")
    print("=" * 72)
    print(package["name"], package["version"], package["license"])
    for path in licenses:
        print(path.name)
        print(path.read_text(encoding="utf-8"))

#!/usr/bin/env python3
"""Rewrite non-ASCII characters in the extension's scripts as \\uXXXX escapes.

WebKit reads extension script files as Latin-1 unless told otherwise, so a literal
ellipsis or arrow in the source would show up garbled in Safari. Run after editing."""
import glob, os, sys
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extension")
def escape(ch):
    cp = ord(ch)
    if cp <= 0xFFFF:
        return "\\u%04x" % cp
    cp -= 0x10000
    return "\\u%04x\\u%04x" % (0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF))
changed = 0
for path in sorted(glob.glob(os.path.join(root, "*.js"))):
    src = open(path, encoding="utf-8").read()
    out = "".join(c if ord(c) < 128 else escape(c) for c in src)
    if out != src:
        open(path, "w", encoding="utf-8").write(out)
        changed += 1
        print("escaped:", os.path.basename(path))
sys.exit(0)

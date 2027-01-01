set shell := ["powershell.exe", "-NoProfile", "-Command"]

# Build the whole local preview, including the clean disk.
default: build-all

build-all:
    @& ./tools/build.ps1 all

# Rebuild the simulator and page, reusing the current image.
build:
    @& ./tools/build.ps1 build

image:
    @& ./tools/build.ps1 image

test:
    @& ./tools/build.ps1 test

serve:
    @& ./tools/build.ps1 serve

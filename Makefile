VERSION  ?= 152.0.4
RELEASE  ?= beta.28

# Auto-detect host architecture; map arm64 (macOS) → aarch64
UNAME_ARCH := $(shell uname -m)
ifeq ($(UNAME_ARCH),arm64)
  ARCH ?= aarch64
else
  ARCH ?= $(UNAME_ARCH)
endif

# Map ARCH to the platform suffixes used by upstream release filenames
ifeq ($(ARCH),aarch64)
  CAMOUFOX_ARCH := arm64
  YTDLP_ARCH    := _aarch64
  YTDLP_SHA256 := b16e4dab368a816cd05d477d698a605a6ae87ccee1c8ffd38fa21d7254141fcc
else
  CAMOUFOX_ARCH := x86_64
  YTDLP_ARCH    :=
  YTDLP_SHA256 := 58162f9bfdc27458ea47bfcb311cf47028f17d8154a8bf7d689861d46399230a
endif

IMAGE        := camofox-browser:$(VERSION)-$(ARCH)
CAMOUFOX_ZIP := dist/camoufox-$(ARCH).zip
YTDLP_BIN    := dist/yt-dlp-$(ARCH)

CAMOUFOX_URL := https://github.com/daijro/camoufox/releases/download/v$(VERSION)-$(RELEASE)/camoufox-$(VERSION)-$(RELEASE)-lin.$(CAMOUFOX_ARCH).zip
YTDLP_URL    := https://github.com/yt-dlp/yt-dlp/releases/download/2026.08.19/yt-dlp_linux$(YTDLP_ARCH)

.PHONY: build build-arm64 build-x86 fetch fetch-arm64 fetch-x86 up down reset clean

## Build the Docker image for the current ARCH (default: x86_64)
build:
	docker build --no-cache \
	  --build-arg CAMOUFOX_SHA256="$(CAMOUFOX_SHA256)" \
	  --build-arg ARCH=$(CAMOUFOX_ARCH) \
	  --build-arg CAMOUFOX_VERSION=$(VERSION) \
	  --build-arg CAMOUFOX_RELEASE=$(RELEASE) \
	  -t $(IMAGE) .

## Convenience targets
build-arm64:
	$(MAKE) build ARCH=aarch64

build-x86:
	$(MAKE) build ARCH=x86_64

## Download both binaries into dist/ for the current ARCH
fetch:
	mkdir -p dist
	sh scripts/fetch-verified.sh "$(CAMOUFOX_URL)" "$(CAMOUFOX_SHA256)" "$(CAMOUFOX_ZIP)"
	sh scripts/fetch-verified.sh "$(YTDLP_URL)" "$(YTDLP_SHA256)" "$(YTDLP_BIN)"

fetch-arm64:
	$(MAKE) fetch ARCH=aarch64

fetch-x86:
	$(MAKE) fetch ARCH=x86_64

up:
	@if ! docker image inspect $(IMAGE) > /dev/null 2>&1; then \
	  $(MAKE) build; \
	fi
	docker run -d --restart unless-stopped --name camofox-browser --shm-size=2g -p 127.0.0.1:9377:9377 -e CAMOFOX_BIND_HOST=0.0.0.0 -e CAMOFOX_ACCESS_KEY -e CAMOFOX_TENANT_ID -e CAMOFOX_ALLOWED_ORIGINS $(IMAGE)

down:
	docker stop camofox-browser && docker rm camofox-browser

reset:
	-docker stop camofox-browser 2>/dev/null
	-docker rm camofox-browser 2>/dev/null
	-docker rmi $(IMAGE) 2>/dev/null
	$(MAKE) build

clean:
	rm -rf dist

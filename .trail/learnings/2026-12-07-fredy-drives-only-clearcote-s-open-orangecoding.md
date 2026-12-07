---
title: "Fredy drives only Clearcote's open build now, CloakBrowser is gone, because Clearcote ships linux-arm64 and the last keyless CloakBrowser build is refused by D…"
author: Orangecoding
date: 2026-12-07
branch: master
cost: { minutes: 25, tokens: 270110 }
id: l-1343dab5
scope: repo
status: active
replaces: l-c5c0d8e8
src: agent
touches:
  - lib/services/extractor/puppeteerExtractor.js
  - index.js
  - test/globalSetup.js
  - AGENTS.md
  - Dockerfile
  - doc/providers.md
  - docker-entrypoint.sh
  - package.json
---

## Decided
2026-12-07, decided by the maintainer on issue 552. Clearcote published a linux-arm64 open build (v0.1.0-pre.26, SDK 0.72.1+ picks it in download() by itself), so the platform switch between Clearcote and CloakBrowser is gone. CloakBrowser was only kept for arm64, its keyless line ended at 146 (everything after 146.0.7680.177.5 is Pro) and DataDome refuses that build on immowelt and SeLoger on any arch.
- The SDK owns which build fits the machine. Fredy keeps no platform list of its own any more and calls download() at startup and in the live test setup.
- Intel Macs have no Clearcote build. Fredy does not start there outside Docker, the SDK throws at startup. Windows on arm64 gets the x64 build (runs under emulation), the SDK does not refuse it.
2026-12-07, issue 552. The arm64 Docker image run natively on an Apple Silicon Mac (OrbStack) gets the same DataDome captcha on immowelt and SeLoger as reported from Neoverse servers. The amd64 image under Rosetta, same IP and search, gets the result page (31 listings in ~9 s). Persona strings were identical in both (Linux x86_64, UA-CH x86, Intel Mesa renderer, MAX_TEXTURE_SIZE 8192), only the NaN high word of Math.sqrt(-1) differed: fff80000 under Rosetta, 7ff80000 native. That makes the amd64 image under Rosetta the clean-IP control for any arm64 test.

## Tried and ruled out
- Keeping CloakBrowser as a fallback for Intel Macs only: a second engine, its binary healing code and its tests for a platform nobody reported running natively.

## Watch out
- On real arm64 hardware the open build still claims x86 (navigator.platform Linux x86_64, UA-CH arch "x86") while V8 gives ARM NaN bits and different OfflineAudioContext sums. alowave223 measured immowelt 403 in 4 of 4 runs there, x64 passes from the same IP. Their A/B with an honest aarch64 persona (different engine, own CDP proxy) passed. The SDK has no arch switch (checked 0.72.3), so this needs Clearcote: asked in clearcote-browser#49 on 2026-12-07. Moving arm64 to Clearcote does not fix immowelt on arm64 by itself.
- On Apple Silicon the macOS build already reports arch "arm" honestly (UA-CH), only Linux arm64 lies.
- The arm64 build needs libatomic1 in the image. Mesa EGL (libegl1) is PR 560, separate.
- Offline tests mock clearcote completely, an SDK bump needs a real launch.

In the code:
- lib/services/extractor/puppeteerExtractor.js: launchBrowser -> launchClearcote only, closeBrowser stops the serve() server, nothing else to kill
- index.js and test/globalSetup.js: download() from clearcote
- Dockerfile: single `download()` pre-download, libatomic1 in apt
- node_modules/clearcote/dist/release.js: platformRelease, linuxArm64Host (which build the SDK picks)
- Read UA-CH architecture on a real https page, on about:blank getHighEntropyValues returns nothing.
- Keep DataDome runs to one or two per portal and day, the home IP gets flagged otherwise and both images fail.
- docker build per platform tag (fredy-local:...-arm64 / -amd64), a pull or build of one platform replaces the other under the same tag.

- probe: launchBrowser + fetchResultPageHtml(browser, url, siteOf(url)) from lib/services/immowelt/immoweltBff.js, run inside the image with `docker run --platform linux/arm64 ... node probe.mjs /fredy <url>`
- test URLs: test/provider/testProvider.json (immowelt AD08DE8634, seloger AD08FR31096)

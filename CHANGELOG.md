# Changelog

## [0.5.5](https://github.com/FantasticDevHQ/repo-gates/compare/v0.5.4...v0.5.5) (2026-12-28)


### Maintenance

* **deps:** bump semver ([f8a6007](https://github.com/FantasticDevHQ/repo-gates/commit/f8a60077e567ea13f190dffc4731919ab167f7d0))
* **deps:** bump semver from 7.8.5 to 7.8.6 in the production-dependencies group across 1 directory ([#57](https://github.com/FantasticDevHQ/repo-gates/issues/57)) ([f8a6007](https://github.com/FantasticDevHQ/repo-gates/commit/f8a60077e567ea13f190dffc4731919ab167f7d0))
* **deps:** bump the development-dependencies group across 1 directory with 4 updates ([#58](https://github.com/FantasticDevHQ/repo-gates/issues/58)) ([0f0f8b8](https://github.com/FantasticDevHQ/repo-gates/commit/0f0f8b8b60a5e54bbfbf5444b8a78a5fc3897134))


### Continuous Integration

* **deps:** bump the github-actions group with 3 updates ([#56](https://github.com/FantasticDevHQ/repo-gates/issues/56)) ([bf51c10](https://github.com/FantasticDevHQ/repo-gates/commit/bf51c106f88f01eea2f6380769121f9df6bdcbf5))

## [0.5.4](https://github.com/FantasticDevHQ/repo-gates/compare/v0.5.3...v0.5.4) (2026-12-25)


### Continuous Integration

* **runners:** switch public OSS workflows to ubuntu-24.04 and add CI guardrails ([#54](https://github.com/FantasticDevHQ/repo-gates/issues/54)) ([5f995dd](https://github.com/FantasticDevHQ/repo-gates/commit/5f995dd588fe02a55b3db0305bb3548d3b83d233))

## [0.5.3](https://github.com/FantasticDevHQ/repo-gates/compare/v0.5.2...v0.5.3) (2026-12-13)


### Continuous Integration

* **security:** OSS-110 add read-only release credential verification ([#52](https://github.com/FantasticDevHQ/repo-gates/issues/52)) ([8cf8cbe](https://github.com/FantasticDevHQ/repo-gates/commit/8cf8cbeb8ca3d851318e4848ee9663355f08d003))

## [0.5.2](https://github.com/FantasticDevHQ/repo-gates/compare/v0.5.1...v0.5.2) (2026-12-12)


### Continuous Integration

* **security:** OSS-102 isolate release App credentials ([#50](https://github.com/FantasticDevHQ/repo-gates/issues/50)) ([9500f92](https://github.com/FantasticDevHQ/repo-gates/commit/9500f92509cc303dbacc6a68cc71d971046fc639))

## [0.5.1](https://github.com/FantasticDevHQ/repo-gates/compare/v0.5.0...v0.5.1) (2026-12-12)


### Continuous Integration

* **security:** OSS-91 harden contributor workflow ownership ([#48](https://github.com/FantasticDevHQ/repo-gates/issues/48)) ([e9a47e0](https://github.com/FantasticDevHQ/repo-gates/commit/e9a47e018e77e593235bbc8a3f779c5739dfab57))

## [0.5.0](https://github.com/FantasticDevHQ/repo-gates/compare/v0.4.2...v0.5.0) (2026-12-08)


### Features

* **check-all:** FORG-196 support CI gate groups, filters, and opt-in concurrency ([#47](https://github.com/FantasticDevHQ/repo-gates/issues/47)) ([4facb6b](https://github.com/FantasticDevHQ/repo-gates/commit/4facb6bb2e0b15ecc61ce3efa5dd882e586e86f9))


### Continuous Integration

* **standards:** FORG-193 restore trusted PR standard runs and pin them with tests ([#44](https://github.com/FantasticDevHQ/repo-gates/issues/44)) ([5e379db](https://github.com/FantasticDevHQ/repo-gates/commit/5e379db3d9caf0aaf6d3ba563678961de2fd9a22))

## [0.4.2](https://github.com/FantasticDevHQ/repo-gates/compare/v0.4.1...v0.4.2) (2026-12-08)


### Bug Fixes

* **check-all:** FORG-191 stream gate output to a bounded digest ([#42](https://github.com/FantasticDevHQ/repo-gates/issues/42)) ([6a207e9](https://github.com/FantasticDevHQ/repo-gates/commit/6a207e939cc4eeb4a69e0d99cf71abddf2953b3f))


### Documentation

* **community:** adopt organization community health defaults ([#35](https://github.com/FantasticDevHQ/repo-gates/issues/35)) ([46f7012](https://github.com/FantasticDevHQ/repo-gates/commit/46f7012a0ab003923a63cec16a27c042fffb9abe))


### Continuous Integration

* **build:** FORG-192 verify and retain the packed package ([#43](https://github.com/FantasticDevHQ/repo-gates/issues/43)) ([79a0b63](https://github.com/FantasticDevHQ/repo-gates/commit/79a0b6377b9da21f63df820e12c4eda2b1a4f5a8))
* **release:** OSS-43 make release PRs meet the PR standard ([#38](https://github.com/FantasticDevHQ/repo-gates/issues/38)) ([c1d9f57](https://github.com/FantasticDevHQ/repo-gates/commit/c1d9f576770277743aabb8e6387d07b9dbe4f778))
* **standards:** add the issue standard workflow ([#37](https://github.com/FantasticDevHQ/repo-gates/issues/37)) ([753bf61](https://github.com/FantasticDevHQ/repo-gates/commit/753bf615abfdc71636cae449ab39281ea655877a))
* **standards:** add the PR standard re-run workflow ([#39](https://github.com/FantasticDevHQ/repo-gates/issues/39)) ([173818e](https://github.com/FantasticDevHQ/repo-gates/commit/173818e39339f9af0b411bc2e2076d9dabbc65b0))
* **standards:** FORG-194 validate current PR metadata on reruns ([#45](https://github.com/FantasticDevHQ/repo-gates/issues/45)) ([fb14250](https://github.com/FantasticDevHQ/repo-gates/commit/fb14250b7353ed96708493f1f192cbbb763921a2))
* **standards:** inherit pull request ticket linkage (OSS-57) ([de7b5cc](https://github.com/FantasticDevHQ/repo-gates/commit/de7b5cc8551d05b4864efccbf6709832eabd0fc4))
* **standards:** OSS-57 inherit ticket linkage from the pull request ([#40](https://github.com/FantasticDevHQ/repo-gates/issues/40)) ([de7b5cc](https://github.com/FantasticDevHQ/repo-gates/commit/de7b5cc8551d05b4864efccbf6709832eabd0fc4))

## [0.4.1](https://github.com/FantasticDevHQ/repo-gates/compare/v0.4.0...v0.4.1) (2026-11-02)


### Documentation

* FANT-123 add the Fantastic.Dev README header ([#32](https://github.com/FantasticDevHQ/repo-gates/issues/32)) ([d6c1dee](https://github.com/FantasticDevHQ/repo-gates/commit/d6c1dee4ba5ef7a36e7b014453e51889abab4c03))
* FTD-236 expose agent setup and correct attribution ([#33](https://github.com/FantasticDevHQ/repo-gates/issues/33)) ([6b0c1f2](https://github.com/FantasticDevHQ/repo-gates/commit/6b0c1f2982c3083c97f8beede5dc7334618ab23f))


### Maintenance

* FANT-110 adopt repository PR and worktree standards ([#29](https://github.com/FantasticDevHQ/repo-gates/issues/29)) ([b6b0071](https://github.com/FantasticDevHQ/repo-gates/commit/b6b0071122d7581d0e5334d274addd8ef4bf6b67))


### Continuous Integration

* FANT-110 emit canonical repository quality status ([#31](https://github.com/FantasticDevHQ/repo-gates/issues/31)) ([3e3d0c2](https://github.com/FantasticDevHQ/repo-gates/commit/3e3d0c2d1632ad982815cefbc11aac9f203dd789))

## [0.4.0](https://github.com/FantasticDevHQ/repo-gates/compare/v0.3.3...v0.4.0) (2026-10-06)


### Features

* **check-size:** fileSize.extensions counts files beyond the source extensions ([#28](https://github.com/FantasticDevHQ/repo-gates/issues/28)) ([ca6edab](https://github.com/FantasticDevHQ/repo-gates/commit/ca6edaba8e29d5e6e3eaf3444ecdc5be591818e9))


### Continuous Integration

* **release:** open release PRs with a GitHub App token ([#26](https://github.com/FantasticDevHQ/repo-gates/issues/26)) ([246f6f2](https://github.com/FantasticDevHQ/repo-gates/commit/246f6f2ec8348f966bd4baa6db666d489630d786))

## [0.3.3](https://github.com/FantasticDevHQ/repo-gates/compare/v0.3.2...v0.3.3) (2026-09-26)


### Bug Fixes

* **deps:** restore dependency ranges reverted by the 0.3.2 release ([#24](https://github.com/FantasticDevHQ/repo-gates/issues/24)) ([6505c49](https://github.com/FantasticDevHQ/repo-gates/commit/6505c49b4c1195d008dded80d371300b54a7954e))

## [0.3.2](https://github.com/FantasticDevHQ/repo-gates/compare/v0.3.1...v0.3.2) (2026-09-26)


### Maintenance

* **deps:** update dependencies, pnpm and GitHub Actions ([#22](https://github.com/FantasticDevHQ/repo-gates/issues/22)) ([cae2a19](https://github.com/FantasticDevHQ/repo-gates/commit/cae2a1906cd6f2a332df37d874a01181f5f1e064))

## [0.3.1](https://github.com/FantasticDevHQ/repo-gates/compare/v0.3.0...v0.3.1) (2026-09-26)


### Documentation

* drop migration notes for the old personal package ([#20](https://github.com/FantasticDevHQ/repo-gates/issues/20)) ([91f9610](https://github.com/FantasticDevHQ/repo-gates/commit/91f96102d0056da72f58ec69b9dae4d9cb07917b))

## [0.3.0](https://github.com/FantasticDevHQ/repo-gates/compare/v0.2.3...v0.3.0) (2026-09-22)


### Features

* **coverage:** add --partial so CI can scope coverage to affected packages ([#12](https://github.com/FantasticDevHQ/repo-gates/issues/12)) ([201cb42](https://github.com/FantasticDevHQ/repo-gates/commit/201cb42bc285c9415b0d0b2d827205fe0be08f00))

## [0.2.3](https://github.com/FantasticDevHQ/repo-gates/compare/v0.2.2...v0.2.3) (2026-09-22)


### Continuous Integration

* automate version bumps and npm releases ([#17](https://github.com/FantasticDevHQ/repo-gates/issues/17)) ([9f59d78](https://github.com/FantasticDevHQ/repo-gates/commit/9f59d78f45768c376ace5026293b3f523eb064bb))

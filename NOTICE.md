# Third-party parts

| Part                                                                | Files                                        | License                                       |
| ------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------- |
| [v86](https://github.com/copy/v86)                                  | `public/vm/libv86.mjs`, `public/vm/v86.wasm` | BSD 2-Clause, see `public/vm/LICENSE-v86.txt` |
| [SeaBIOS](https://www.seabios.org)                                  | `public/vm/seabios.bin`                      | LGPL v3                                       |
| [Bochs VGABIOS](https://www.nongnu.org/vgabios/)                    | `public/vm/vgabios.bin`                      | LGPL v2.1                                     |
| [Schibsted Grotesk](https://github.com/schibsted/schibsted-grotesk) | `public/fonts/schibsted-grotesk.woff2`       | SIL OFL 1.1                                   |
| [Commit Mono](https://commitmono.com)                               | `public/fonts/commit-mono.woff2`             | SIL OFL 1.1                                   |

`npm run image` downloads [Alpine Linux](https://alpinelinux.org) packages, among them the Linux kernel, busybox, musl and Python. They keep their own licenses and are not part of this repository.

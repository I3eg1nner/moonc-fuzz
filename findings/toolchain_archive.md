# Freezing the pinned toolchain (local only)

Date: 2026-11-19. Local archive example:
`moonbit-0.1.20261104-linux-x86_64.tar.gz`, 222,214,904 bytes,
sha256 `4b1aee737cb004df8a220ae6d8fab69646a8a153d72ab969e56735cbae4bee4f`.

> **Distribution status:** the archive is **not distributed** by this repository.
> It was removed from the public release because `moonc` is a closed-source
> compiler and no written redistribution permission was available. The script
> below is for local, self-use archives only. Do not upload the resulting
> tarball to this repository, a release, a CI artifact, or a public mirror.
> See `THIRD_PARTY_NOTICES.md`.

## The problem this closes

Every piece of evidence in this repository is stated against a pin:
`moon 0.1.20261104 (940aa18)`, `moonc v0.10.20+65efd5b93`,
`moonrun 0.1.20261104`. That pin cannot be installed from upstream today:

- `https://cli.moonbitlang.com/install/unix.sh` installs `latest` only;
- every versioned path tried under `cli.moonbitlang.com/binaries/<version>/...`
  answers 403, including the exact version string reported by `moon version`;
- there is no public release mirror for the compiler binary that we could find.

So the evidence had an expiry date: the day `latest` moved, "reproduce this on
the pin" became an instruction nobody could follow. A pin that cannot be
restored is a note, not a pin.

## What is frozen

`scripts/archive_toolchain.sh` packs a working `MOON_HOME`:

| Path | Contents | Why |
|---|---|---|
| `bin/` | `moon`, `moonc`, `moonrun`, `moon-lsp`, `moonfmt`, `mooninfo`, `mooncake`, `moon_cove_report`, `moon-wasm-opt`, wasm tools | the toolchain proper |
| `lib/core/` incl. `lib/core/_build/` | core library sources **and the prebuilt bundle** | the toolchain does not rebuild core on first use; without the bundle every build fails with `input .../bundle/bigint/bigint.mi missing` |
| `lib/runtime/`, `lib/*.a`, `lib/*.o` | native runtime, `libtcc1.a`, backtrace shims | native link |
| `include/` | `moonbit.h` and friends | native stubs |
| `registry/index/`, `registry/symbols/` | dependency index | `moon` rejects a `moon.mod` dependency as "not found in the registry" without it |
| `MANIFEST.txt` | `moon version --all` plus per-binary sha256 | lets a restored archive be checked without trusting file names |

Deliberately excluded (regenerable or irrelevant to building and testing):
`bin/moondoc`, `bin/moonc-prove`, `bin/moonsearch`, `lib/why3`,
`registry/cache` (dependency tarballs; `.mooncakes/` or `moon update` supplies
those).

Two things this archive deliberately does **not** do:

- it does not make the *machine* reproducible (glibc, libm, QEMU version for
  the trace work are host properties, not toolchain properties);
- it does not pin the registry index, which is a moving mirror. A module whose
  version is not already in `.mooncakes/` may resolve differently in future.

## Restore

```bash
tar -xzf moonbit-0.1.20261104-linux-x86_64.tar.gz -C /opt/moonbit
export MOON_HOME=/opt/moonbit/moonbit-0.1.20261104-linux-x86_64
export PATH="$MOON_HOME/bin:$PATH"
moon version --all        # must print moonc v0.10.20+65efd5b93
```

`MOON_HOME` must point at the extracted directory itself (the one containing
`bin/` and `lib/`), not at its parent.

## Verification performed

`scripts/verify_toolchain_archive.sh` extracts the archive into a fresh temp
directory and does three things; all three passed on the archive above
(2026-11-19):

| Check | Result |
|---|---|
| `moon version --all` from the extracted tree | `moon 0.1.20261104`, `moonc v0.10.20+65efd5b93`, `moonrun 0.1.20261104` |
| build a dependency-free package (`moon build --target native`) | ok, `tiny.exe` produced |
| build this repository (`moon build --target native`) | ok, all 22 commands linked |

The first attempt at this archive was wrong in two ways, both caught by that
script rather than by inspection: excluding `lib/core/_build` broke every build
(`bundle/bigint/bigint.mi missing`), and excluding `registry/index` broke
dependency resolution for this repository (`moonbitlang/x` "not found in the
registry"). The archive was rebuilt with both included; the version above is
the verified one.

Per-binary hashes are inside `MANIFEST.txt`; the two that matter for the defect
work are

```text
ec9d278bc212bf47e9ae38457e53635c2d9590aeb3ff1db18356afc8a2872f4f  bin/moonc
5b9f19e9f4874a7ba56624ef3a9bdcd7571702efa01c8a365eede252c2f8801d  bin/moon-lsp
```

The `moon-lsp` hash matches the one recorded in the F11/F12 PoCs, so the LSP
defects remain checkable against the same binary they were found on.

## Where it lives

The archive is **not stored in git and not attached to any public release**.
The repository does not distribute it: 222 MB in git would be paid for on every
clone, and the compiler's redistribution terms are unclear.

Local use only:

```bash
scripts/archive_toolchain.sh /tmp      # create a local archive from your MOON_HOME
scripts/verify_toolchain_archive.sh /tmp/moonbit-*-linux-x86_64.tar.gz
```

The `pinned-evidence` CI job is opt-in: it runs only when the repository
variable `MOONBIT_TOOLCHAIN_URL` points at a toolchain the maintainer is allowed
to access. The default workflow does not download or publish the archive. The
first historical green run was
[44570253756](https://github.com/I3eg1nner/moonc-fuzz/actions/runs/44570253756)
(2026-11-19, 3m23s).

## What this changes about the claims

- "Reproducible on the pin" is now an executable statement, not a version
  string: the archive restores a compiler that reproduces the 12 defect
  regressions and the 18 acceptance gates (15 of them in `--profile core`).
- The forward-compatibility canary (CI on `latest`) stays separate: the archive
  is how the evidence is re-derived, CI is how we learn that a future toolchain
  breaks the harness.
- It does not extend the evidence's life forever. If the compiler's *runtime*
  dependencies on this host change, the archive's binaries may stop working;
  the archive freezes the compiler, not the operating system.

## v0.2.0 — 1.0 RC1 local archive

- Version: `moon 0.1.20261126 (ccd306a 2026-11-26)` /
  `moonc v1.0.0-rc1+3c0520448 (2026-11-26)`
- Local file name: `moonbit-0.1.20261126-linux-x86_64.tar.gz`
- Size: 227 MB
- sha256: `22e7ac334229ca4abca39d565e04839a6d7c890182945b17610108615a8213ce`
- Includes `bin/moonc-prove` and `lib/why3` (1347 proof gate).
- Excludes the host-local `bin/node` symlink and all non-toolchain symlinks.
- **Not distributed**; the public release asset was removed.
- v0.1.0 numbers above are historical and unchanged.

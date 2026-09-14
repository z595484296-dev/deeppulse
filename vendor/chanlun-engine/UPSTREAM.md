# Vendored upstream source

- Repository: https://github.com/chanlunym666/chanlun-engine
- Pinned commit: 27cf32b17be5311f2d64787e6b7694aa8b1dac95
- License: MIT; see LICENSE. Copyright remains with the upstream author.
- Included unchanged: LICENSE, README.md, chanlun/Cargo.toml, chanlun/Cargo.lock,
  chanlun/src/lib.rs, chanlun/src/guidao.rs, chanlun/src/zhongshu.rs,
  chanlun/tests/compare_output.rs.
- Excluded: terminal plugins, prebuilt DLLs, deployment scripts.
- Core dependency in the upstream lockfile: log 0.4.34.

The DeepPulse adapter is maintained separately in integrations/chanlun-engine.
Upstream defaults include Case3/Case4 extensions. Disabling those extensions
does not establish conformance to any strict Chan definition. Upstream center
construction is nonstandard and retains single-reverse / non-overlap fallbacks.
Do not relabel these as confirmed trading signals.

# Upstream

Vendored from [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) at commit `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b`, using that commit's `install-anti-slop` skill assets. It is MIT licensed; see `LICENSE`.

Selected rules were merged from [K-Mistele/anti-slop](https://github.com/K-Mistele/anti-slop) at commit `b7c1619b4d51b4815e89ba3700a975a6ec54b8c3`, also MIT licensed.

These files are maintained locally now. To take upstream fixes, follow the upstream `install-anti-slop` update procedure: stage the new revision beside this copy and merge it, never overwrite.

## Local changes

- **Added from K-Mistele/anti-slop:**
  - `no-manual-tagged-type`
  - `prefer-tagged-error-handling`
  - `require-operation-span`
  - `require-cause-when-narrowing`
  - `max-ternary-depth`, at its upstream default depth of two

  All run offline at `error`, and their upstream tests come with them.

- **Not taken from that fork:**
  - **Dropped after trial:** `prefer-yield-service`, `no-service-parameters` and `no-ordie-in-service-construction`. Their deliberate exceptions outnumbered real findings.
  - **Not imported:** `no-disabled-type-assertion-rules`, `no-conditional-spread` and `require-service-make-layer`.
- **`no-unknown-parameters`:** a promise rejection handler's first parameter is exempt, since it receives `unknown` by nature.
- **`shared/dictionary-types.ts`:** typechecks under `noUncheckedIndexedAccess`. Behaviour is unchanged.
- **Every rule message:** says what is wrong, why it matters, and `Fix:` with a concrete step. Rule ids, logic and fixers are unchanged.

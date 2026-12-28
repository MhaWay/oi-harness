# Changelog

## ALPHA-GOV-ISO-01 — ISO-BC07: memory RPC surfaces — reserved global access (P0, memory-isolation correction)

- The four memory RPC surfaces (`memory.add`, `memory.forget`, `memory.search`,
  `memory.list`) now resolve the caller's memory VISIBILITY host-side, per
  call: GLOBAL memory visibility is reserved to the ADMINISTRATIVE authority
  (authenticated admin context); a paired device's access is confined to its
  AUTHORIZED memories, resolved through the new host-wired
  `deviceMemoryScopeResolver` seam (device↔principal binding is host-derived
  — NEVER from client-declared params; a device wildcard scope never elevates
  a device to memory-global; distinct devices never automatically share a
  principal). An unverifiable caller (neither admin nor device) or a device
  without a resolvable scope (absent/revoked pairing record, resolver absent)
  gets the PRUDENT behaviour: empty read results, refused writes, zero
  mutation, no existence oracle (absent and out-of-scope refuse identically).
  Revocation takes effect at the next call even over an already-open
  connection (the durable pairing record is re-read at every call).
- The method invocation gate (`#checkScope`, scope hierarchy read < write <
  admin) is UNCHANGED — level 1 (may the caller invoke the method) and level
  2 (which records may the caller read/modify) remain independent; passing
  level 1 never implies passing level 2. `authz.test.ts` stays invariant.
- This is an intentional, authorized correction of the memory isolation:
  device global memory visibility was previously reachable by any caller.
- Witnesses: `packages/gateway/test/g001-iso12-rpc-memory-access.test.ts`
  (ISO12-A..H, real gateway on loopback + WS, manifest suite
  `g001-iso12-rpc-memory-access`, category e2e, isolation temp-dir,
  portPolicy dynamic).

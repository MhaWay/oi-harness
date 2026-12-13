import { readFileSync, writeFileSync } from "node:fs";

// ============ presence-control-plane.ts ============
let cp = readFileSync("packages/gateway/src/presence-control-plane.ts", "utf8");
const cpEdits = [
  {
    old: "  watch: {\n    id: string;\n    /** BI-3 / AU-5: the remit is an enforced bound (limits, never creates). */\n    remit: readonly string[];",
    neu: "  watch: {\n    id: string;\n    /** BI-3 / AU-5: the remit is an enforced bound (limits, never creates). */\n    remit: readonly string[];\n    /** C-F02-R (REV-C-001-08): the OBSERVATIONAL remit NEVER confers\n     *  authority — the AU-5 intersection reads ONLY the watch's explicit\n     *  ACTION scope (this field). Absent/empty => EMPTY intersection =>\n     *  REFUSE_ACT (fail closed). */\n    actions?: readonly string[];",
  },
  {
    old: "        watchRemit: wake.watch && Array.isArray(wake.watch.remit) ? wake.watch.remit : [],",
    neu: "        // C-F02-R: the AU-5 intersection reads ONLY the explicit ACTION\n        // scope (the observation remit NEVER confers authority).\n        watchRemit: wake.watch && Array.isArray(wake.watch.actions) ? wake.watch.actions : [],",
  },
];
let cpPos = 0;
for (const e of cpEdits) {
  const n = cp.split(e.old).length - 1;
  if (n !== 1) { console.error("CP MISS/COUNT " + n + ": " + e.old.slice(0, 60)); process.exit(1); }
  const i = cp.indexOf(e.old);
  if (i < cpPos) { console.error("CP ORDER"); process.exit(1); }
  cpPos = i + e.neu.length;
  cp = cp.replace(e.old, e.neu);
}
writeFileSync("packages/gateway/src/presence-control-plane.ts", cp, "utf8");
console.log("control-plane OK");

// ============ presence-gateway.ts ============
let pg = readFileSync("packages/gateway/src/presence-gateway.ts", "utf8");
const pgEdits = [
  { // 1. delete #effectiveWatchScope (comment + method)
    old: "  /** C-F02: the watch's EFFECTIVE persisted scope — the observational\n   *  remit UNION the declared action scope (deduped). The derivation\n   *  READS this owner-registered configuration and NEVER re-expands it;\n   *  a missing action scope contributes NOTHING (never the owner's full\n   *  standing list). */\n  #effectiveWatchScope(watchId: string): readonly string[] | undefined {\n    const remit = this.#persistedWatchRemit(watchId);\n    const actions = this.#persistedWatchActions(watchId);\n    if (remit === undefined && actions === undefined) return undefined;\n    const out: string[] = [];\n    for (const s of [...(remit ?? []), ...(actions ?? [])]) {\n      const t = typeof s === \"string\" ? s.trim() : \"\";\n      if (t.length > 0 && !out.includes(t)) out.push(t);\n    }\n    return out.length > 0 ? out : undefined;\n  }\n\n",
    neu: "",
  },
  { // 2. delete #registrationEffectiveScope (comment + method)
    old: "  /** C-F02: the registration scope as ONE effective array (remit ∪\n   *  declared actions — what the derivation reads; the persisted record\n   *  keeps the two SEPARATE). */\n  #registrationEffectiveScope(base: readonly string[], watchId?: string): readonly string[] {\n    const s = this.#registrationScope(base, watchId);\n    const out: string[] = [];\n    for (const t of [...s.remit, ...s.actions]) {\n      if (!out.includes(t)) out.push(t);\n    }\n    return out;\n  }\n\n",
    neu: "",
  },
  { // 3. ingress: preserve existing watch owner/config
    old: "    const ownerPrincipalId = String(callerPrincipalId ?? \"\").trim() || this.principalId;\n    try {\n      this.attention.configureWatch({\n        watchId,\n        ownerPrincipalId,\n        // C-F02 (REV-C-001-07): the registration persists the\n        //    OBSERVATIONAL remit and the EXPLICIT owner-declared ACTION\n        //    SCOPE SEPARATELY (observes vs actions). The union with the\n        //    owner's full standing authorizations is RETIRED — a missing\n        //    action scope stays EMPTY (fail closed at the derivation).\n        //    callerPrincipalId is DERIVED from the REAL RPC auth context\n        //    — never caller-supplied text (C-W07).\n        remit: this.#registrationScope(Array.isArray(w.remit) && w.remit.length > 0 ? w.remit : [\"initiative\"], watchId).remit,\n        actions: this.#registrationScope(Array.isArray(w.remit) && w.remit.length > 0 ? w.remit : [\"initiative\"], watchId).actions,\n        governed: true,\n        bounds: { wakesPerDay: 50, cooldownMs: 0 },\n      });\n    } catch (err) {\n      return { watchId, ok: false, outcome: \"refused_config\", reason: \"the attention watch could not be configured — refused (fail closed; TS-7: no downgrade): \" + String(err) };\n    }",
    neu: "    const ownerPrincipalId = String(callerPrincipalId ?? \"\").trim() || this.principalId;\n    // C-F02-R (REV-C-001-08): INGRESS NEVER OVERWRITES AUTHORITATIVE\n    //    CONFIGURATION — the signal EMITTER cannot redefine the owner or\n    //    the configuration of an EXISTING watch: ONLY an ABSENT watch is\n    //    registered (the first registration binds the caller as its\n    //    owner); an EXISTING watch keeps its persisted owner + config\n    //    UNTOUCHED (the SAME discipline as the admission convergence).\n    let existingWatch: unknown;\n    try { existingWatch = this.attention.getWatch(watchId); } catch { existingWatch = undefined; }\n    if (existingWatch) {\n      this.#audit(\"presence.ingress.config_preserved\", { watchId, detail: \"C-F02-R: the watch EXISTS — its persisted owner + configuration are PRESERVED (the event emitter NEVER redefines an existing watch)\" });\n    } else {\n      try {\n        this.attention.configureWatch({\n          watchId,\n          ownerPrincipalId,\n          // C-F02 (REV-C-001-07): the registration persists the\n          //    OBSERVATIONAL remit and the EXPLICIT owner-declared ACTION\n          //    SCOPE SEPARATELY (observes vs actions). The union with the\n          //    owner's full standing authorizations is RETIRED — a missing\n          //    action scope stays EMPTY (fail closed at the derivation).\n          //    callerPrincipalId is DERIVED from the REAL RPC auth context\n          //    — never caller-supplied text (C-W07).\n          remit: this.#registrationScope(Array.isArray(w.remit) && w.remit.length > 0 ? w.remit : [\"initiative\"], watchId).remit,\n          actions: this.#registrationScope(Array.isArray(w.remit) && w.remit.length > 0 ? w.remit : [\"initiative\"], watchId).actions,\n          governed: true,\n          bounds: { wakesPerDay: 50, cooldownMs: 0 },\n        });\n      } catch (err) {\n        return { watchId, ok: false, outcome: \"refused_config\", reason: \"the attention watch could not be configured — refused (fail closed; TS-7: no downgrade): \" + String(err) };\n      }\n    }",
  },
  { // 4. wake record: remit (observational) + actions (authority) SEPARATE
    old: "        // C-W02-R(b)/(c): the control-plane watch record carries the\n        // SAME authoritative scope as the launch-time derivation — the\n        // PERSISTED remit (owner-registered configuration; the derivation\n        // NEVER re-expands it) and the PER-PRINCIPAL owner\n        // authorizations (the service principal is NEVER the operational\n        // identity when the authenticated owner is wired).\n        remit:\n          // C-F02: the EFFECTIVE persisted scope (observational remit ∪\n          // declared action scope — the owner-registered configuration;\n          // never re-expanded with the owner's full authorizations).\n          this.#effectiveWatchScope(input.watchId) ??\n          this.#registrationEffectiveScope(input.remit ?? [\"scheduled\"], input.watchId),",
    neu: "        // C-F02-R (REV-C-001-08): SEMANTIC SEPARATION — the\n        // OBSERVATIONAL remit determines event relevance and NEVER\n        // confers authority; the ACTION scope is the ONLY ceiling source\n        // (the AU-5 intersection). A missing action scope contributes\n        // NOTHING (EMPTY => REFUSE_ACT, fail closed).\n        remit:\n          this.#persistedWatchRemit(input.watchId) ??\n          this.#registrationScope(input.remit ?? [\"scheduled\"], input.watchId).remit,\n        actions:\n          this.#persistedWatchActions(input.watchId) ??\n          this.#registrationScope(input.remit ?? [\"scheduled\"], input.watchId).actions,",
  },
  { // 5. ownership check before the serialization claim
    old: "    // C-F05 (REV-C-001-07): a BLOCKED objective (or an indeterminate\n    // predecessor / unverified handoff) authorizes NO dependent mutating\n    // work — the EXISTING PO-10 predicate (dependentWorkAllowed) gates\n    // the launch BEFORE the serialization claim.",
    neu: "    // C-F02-R (REV-C-001-08): VERIFY THE OBJECTIVE'S OWNERSHIP BEFORE\n    // authorizing the launch — the objective must belong to the\n    // AUTHENTICATED owner (the watch's persisted owner, else the\n    // host-wired owner). The technical service identity and the owner\n    // stay DISTINCT but BOTH bound to the mission (AU-4/AU-6): an\n    // objective owned by SOMEONE ELSE (or unreadable) is REFUSED.\n    if (proposal.objectiveId !== undefined) {\n      const ownerPrincipalCheck =\n        (ctx.watchId !== undefined ? this.#watchOwnerPrincipal(ctx.watchId) : undefined) ??\n        this.#authenticatedOwnerPrincipal();\n      let objOwner: string | undefined;\n      try {\n        const obj = this.objectives.getObjective(proposal.objectiveId);\n        objOwner = obj && typeof obj.ownerPrincipalId === \"string\" && obj.ownerPrincipalId.trim().length > 0 ? obj.ownerPrincipalId.trim() : undefined;\n      } catch {\n        objOwner = undefined;\n      }\n      if (objOwner !== ownerPrincipalCheck) {\n        this.#audit(\"presence.launch.refused_objective_owner\", { wakeId, objectiveId: proposal.objectiveId, ownerPrincipal: ownerPrincipalCheck, objectiveOwner: objOwner ?? null });\n        return {\n          ok: false,\n          stage: \"objective_owner\",\n          reason: \"C-F02-R: objective \" + String(proposal.objectiveId) + \" does NOT belong to the authenticated owner (\" + String(ownerPrincipalCheck) + \"; objective owner: \" + String(objOwner ?? \"UNREADABLE/ABSENT\") + \") — the launch is REFUSED (fail closed; AU-4/AU-6)\",\n          wakeId,\n        };\n      }\n    }\n    // C-F05 (REV-C-001-07): a BLOCKED objective (or an indeterminate\n    // predecessor / unverified handoff) authorizes NO dependent mutating\n    // work — the EXISTING PO-10 predicate (dependentWorkAllowed) gates\n    // the launch BEFORE the serialization claim.",
  },
  { // 6. binding derivation: actions-only ceiling
    old: "      // C-F02: the derivation reads the watch's EFFECTIVE persisted\n      // scope (observational remit ∪ declared action scope) — the\n      // registration NEVER re-expands it with the owner's full\n      // authorizations; a missing action scope contributes NOTHING.\n      const persistedRemit = ctx.watchId !== undefined ? this.#effectiveWatchScope(ctx.watchId) : undefined;\n      const watchRemit = persistedRemit ?? this.#registrationEffectiveScope([\"scheduled\", \"initiative\"], ctx.watchId);\n      binding = derivePresenceAuthorityBinding(\n        this.#derivationInput({\n          ...(ctx.watchId !== undefined ? { watchId: ctx.watchId } : {}),\n          sourceAuthorizations: this.#ownerAuthorizations(ownerPrincipal),\n          watchRemit,\n        }),\n      );\n      this.#audit(\"presence.binding.derived\", {\n        wakeId,\n        ...(ctx.watchId !== undefined ? { watchId: ctx.watchId } : {}),\n        ownerPrincipalId: ownerPrincipal,\n        persistedRemit: persistedRemit !== undefined,\n        ceiling: binding.ceiling,\n      });",
    neu: "      // C-F02-R: the derivation reads ONLY the watch's explicit ACTION\n      // scope (the observation remit NEVER confers authority); a missing\n      // action scope contributes NOTHING (EMPTY ceiling => REFUSE_ACT).\n      const persistedActions = ctx.watchId !== undefined ? this.#persistedWatchActions(ctx.watchId) : undefined;\n      const watchActions = persistedActions ?? this.#registrationScope([\"scheduled\", \"initiative\"], ctx.watchId).actions;\n      binding = derivePresenceAuthorityBinding(\n        this.#derivationInput({\n          ...(ctx.watchId !== undefined ? { watchId: ctx.watchId } : {}),\n          sourceAuthorizations: this.#ownerAuthorizations(ownerPrincipal),\n          watchRemit: watchActions,\n        }),\n      );\n      this.#audit(\"presence.binding.derived\", {\n        wakeId,\n        ...(ctx.watchId !== undefined ? { watchId: ctx.watchId } : {}),\n        ownerPrincipalId: ownerPrincipal,\n        persistedActions: persistedActions !== undefined,\n        ceiling: binding.ceiling,\n      });",
  },
];
let pgPos = 0;
for (const e of pgEdits) {
  const n = pg.split(e.old).length - 1;
  if (n !== 1) { console.error("PG MISS/COUNT " + n + ": " + e.old.slice(0, 60)); process.exit(1); }
  const i = pg.indexOf(e.old);
  if (i < pgPos) { console.error("PG ORDER at " + i + " < " + pgPos); process.exit(1); }
  pgPos = i + e.neu.length;
  pg = pg.replace(e.old, e.neu);
}
writeFileSync("packages/gateway/src/presence-gateway.ts", pg, "utf8");
console.log("presence-gateway OK");

// ============ c-w02r-isolation.test.ts ============
let w = readFileSync("packages/gateway/test/c-w02r-isolation.test.ts", "utf8");
const wOld = "  assert.equal(derived.meta.persistedRemit, true, \"the derivation reads the PERSISTED remit (the owner-registered configuration)\");";
const wNeu = "  assert.equal(derived.meta.persistedActions, true, \"the derivation reads the PERSISTED ACTION scope (C-F02-R: the observation remit NEVER confers authority)\");";
const wn = w.split(wOld).length - 1;
if (wn !== 1) { console.error("W02R MISS/COUNT " + wn); process.exit(1); }
w = w.replace(wOld, wNeu);
writeFileSync("packages/gateway/test/c-w02r-isolation.test.ts", w, "utf8");
console.log("c-w02r OK");
console.log("C-F02-R PATCH APPLIED");
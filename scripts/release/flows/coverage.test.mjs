/**
 * Coverage gate of the release tests (docs/RELEASE.md, "Release tests"; runs in stage source with
 * vitest): every panel of src/panels/registry.tsx and every tool of the MCP server
 * (src-tauri/src/mcp/tools.rs, write.rs, study.rs) is covered by at least one feature flow of stage ui
 * (`covers` of scripts/release/flows/<area>.mjs). Every MCP tool also has a valid (`expect`) and an
 * invalid (`refused`) call in scripts/release/mcp_probe.py. Panels covered only by the generic
 * "every panel opens" flow are listed in `shallow` and printed as a warning.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PANELS } from '../../../src/panels/registry';
import { FLOW_FILES } from './index.mjs';
import { ALL_PANELS } from './panels.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

const files = await Promise.all(FLOW_FILES.map(async (f) => ({ file: f, def: (await import(/* @vite-ignore */ `./${f}`)).default })));

/** Tool names of the Rust definitions (`ToolDef { name: "…"`). */
function rustTools() {
  const names = new Set();
  for (const f of ['tools.rs', 'write.rs', 'study.rs']) {
    const src = readFileSync(join(ROOT, 'src-tauri', 'src', 'mcp', f), 'utf8');
    for (const m of src.matchAll(/ToolDef\s*\{\s*name:\s*"([a-z_]+)"/g)) names.add(m[1]);
  }
  return [...names].sort();
}

const covered = (kind) => new Set(files.flatMap((f) => f.def.covers?.[kind] ?? []));

describe('release flows: coverage gate', () => {
  it('every flow file declares area, covers, shallow and named steps', () => {
    for (const { file, def } of files) {
      expect(typeof def.area, file).toBe('string');
      expect(Array.isArray(def.covers?.panels) && Array.isArray(def.covers?.mcp), `${file}: covers.panels / covers.mcp`).toBe(true);
      expect(Array.isArray(def.shallow), `${file}: shallow`).toBe(true);
      expect(def.flows.length, `${file}: flows`).toBeGreaterThan(0);
      for (const flow of def.flows) {
        expect(typeof flow.name, `${file}: flow name`).toBe('string');
        expect(flow.steps.length, `${file} › ${flow.name}: steps`).toBeGreaterThan(0);
        for (const s of flow.steps) expect(typeof s.name === 'string' && typeof s.run === 'function', `${file} › ${flow.name}: step`).toBe(true);
      }
    }
    expect(new Set(files.map((f) => f.def.area)).size, 'areas are unique').toBe(files.length);
    expect(FLOW_FILES.at(-1), 'session.mjs runs last (it restarts the app)').toBe('session.mjs');
  });

  it('every panel of the registry is covered by a flow', () => {
    const have = covered('panels');
    const ids = PANELS.map((p) => p.id);
    const uncovered = ids.filter((id) => !have.has(id));
    expect(uncovered, `panels without a flow (add them to a flow's covers.panels): ${uncovered.join(', ')}`).toEqual([]);
    const unknown = [...have].filter((id) => !ids.includes(id));
    expect(unknown, `covers.panels names panels that are not registered: ${unknown.join(', ')}`).toEqual([]);
  });

  it('the "every panel opens" flow lists exactly the panels of the registry', () => {
    // The ui flow "panels › the registry is the list" checks the same in the running window.
    const ids = PANELS.map((p) => p.id);
    expect(ids.filter((id) => !ALL_PANELS.includes(id)), 'registered panels missing from ALL_PANELS of flows/panels.mjs').toEqual([]);
    expect(ALL_PANELS.filter((id) => !ids.includes(id)), 'ALL_PANELS of flows/panels.mjs names panels that are not registered').toEqual([]);
    expect(new Set(ALL_PANELS).size, 'ALL_PANELS has no duplicates').toBe(ALL_PANELS.length);
  });

  it('shallow panels are a known list (warning)', () => {
    const shallow = new Set(files.flatMap((f) => f.def.shallow));
    // A panel with a flow of its own must not stay in `shallow`.
    const deep = new Set(files.filter((f) => f.def.area !== 'panels').flatMap((f) => f.def.covers.panels));
    const both = [...shallow].filter((id) => deep.has(id));
    expect(both, `panels with a flow of their own are still listed as shallow: ${both.join(', ')}`).toEqual([]);
    const unknown = [...shallow].filter((id) => !PANELS.some((p) => p.id === id));
    expect(unknown, `shallow names unknown panels: ${unknown.join(', ')}`).toEqual([]);
    if (shallow.size) console.warn(`release flows: ${shallow.size} of ${PANELS.length} panels only have the generic "opens without errors" flow: ${[...shallow].sort().join(', ')}`);
  });

  it('every MCP tool is covered by a flow', () => {
    const tools = rustTools();
    expect(tools.length, 'MCP tool definitions found').toBeGreaterThan(60);
    const have = covered('mcp');
    const uncovered = tools.filter((t) => !have.has(t));
    expect(uncovered, `MCP tools without a flow (add them to a flow's covers.mcp): ${uncovered.join(', ')}`).toEqual([]);
    const unknown = [...have].filter((t) => !tools.includes(t));
    expect(unknown, `covers.mcp names tools that do not exist: ${unknown.join(', ')}`).toEqual([]);
  });

  it('mcp_probe.py calls every MCP tool with valid and invalid input', () => {
    const probe = readFileSync(join(ROOT, 'scripts', 'release', 'mcp_probe.py'), 'utf8');
    const listed = new Set([...probe.matchAll(/^(?:READ|WRITE)_TOOLS = \{([^}]*)\}/gm)].flatMap((m) => [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1])));
    const tools = rustTools();
    expect([...listed].sort(), 'READ_TOOLS | WRITE_TOOLS of mcp_probe.py are the tools of the server').toEqual(tools);
    const calls = (fn) => new Set([...probe.matchAll(new RegExp(`${fn}\\(server, [^\\n]*?, "([a-z_]+)", [{]`, 'g'))].map((m) => m[1]));
    // The loop over the tools without required arguments (refused while AI access is off).
    const loop = /for name in \(([^)]*)\):\s*\n\s*refused\(server, "while AI access is off", name/.exec(probe);
    const refusedLoop = loop ? [...loop[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]) : [];
    const valid = calls('expect');
    const invalid = new Set([...calls('refused'), ...refusedLoop]);
    // open_in_app needs the running app: its valid call is the ui flow mcp.mjs.
    const noValid = tools.filter((t) => !valid.has(t) && t !== 'open_in_app');
    const noInvalid = tools.filter((t) => !invalid.has(t));
    expect(noValid, `MCP tools without a valid call in mcp_probe.py: ${noValid.join(', ')}`).toEqual([]);
    expect(noInvalid, `MCP tools without an invalid call in mcp_probe.py: ${noInvalid.join(', ')}`).toEqual([]);
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Ruleset } from '@openlint/openlint-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { lintDocument, type FlatDiagnostic } from '../lint.js';
import { RULESET_ALIASES } from '../rulesets/policy.js';
import { RulesetLoadError, RulesetService } from '../rulesets/service.js';
import { issuesOf, lintCodes, rulesetOf } from './helpers.js';

const FIXTURES = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const ORG = path.join(FIXTURES, 'org', '.openlint.yaml');
const ASYNCAPI = 'asyncapi: 3.0.0\ninfo:\n  title: Events\n  version: "1.0"\n';

const fallback = RulesetService.fallback();
let configured: RulesetService;

/** Each rule's name, whether it is enabled and its severity, by name. */
function summary(ruleset: Ruleset): [string, boolean, unknown][] {
  return Object.entries(ruleset.rules)
    .map(([name, rule]): [string, boolean, unknown] => [name, rule.enabled, rule.severity])
    .sort(([a], [b]) => a.localeCompare(b));
}

beforeAll(async () => {
  configured = await RulesetService.fromConfig([{ name: 'default', path: ORG, isDefault: true }]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fallback rulesets', () => {
  it('lists oas, asyncapi and arazzo, the openlint: rulesets, with their packages', () => {
    const list = fallback.list();
    expect(list.map(info => [info.name, info.source])).toEqual([
      ['oas', '@openlint/ruleset-openapi'],
      ['asyncapi', '@openlint/ruleset-asyncapi'],
      ['arazzo', '@openlint/ruleset-arazzo'],
    ]);
    for (const info of list) {
      expect(info.isDefault).toBe(true);
      expect(info.ruleCount).toBeGreaterThan(0);
    }
    expect(list[0]?.formats).toContain('OpenAPI 3.x');
    expect(list[1]?.formats).toContain('AsyncAPI 3.x');
    expect(list[2]?.formats).toEqual(['Arazzo 1.0.x']);
  });

  it('lints OpenAPI and AsyncAPI documents with the default ruleset', async () => {
    const ruleset = rulesetOf(fallback.resolve());
    expect(await lintCodes(ruleset)).toContain('oas3-schema');
    expect((await lintCodes(ruleset, ASYNCAPI)).some(code => code.startsWith('asyncapi'))).toBe(true);
  });
});

describe('configured rulesets', () => {
  it('loads a YAML ruleset with a custom function', async () => {
    expect(configured.list()).toEqual([
      { name: 'default', source: ORG, isDefault: true, ruleCount: 1, formats: ['OpenAPI 3.x'] },
    ]);
    expect(await lintCodes(rulesetOf(configured.resolve()))).toEqual(['org-title']);
  });

  it('reads the ruleset file at startup', async () => {
    // Positive control for the readFile spies in this file: a real load is a read they see.
    const readFile = vi.spyOn(fs.promises, 'readFile');
    await RulesetService.fromConfig([{ name: 'default', path: ORG, isDefault: true }]);
    expect(readFile.mock.calls.map(([file]) => (typeof file === 'string' ? path.resolve(file) : file))).toContain(ORG);
  });

  it('reports the ruleset name and path when loading fails', async () => {
    const invalid = path.join(FIXTURES, 'invalid.yaml');
    const missing = path.join(FIXTURES, 'missing.yaml');
    await expect(RulesetService.fromConfig([{ name: 'org', path: invalid, isDefault: true }])).rejects.toThrow(
      /Failed to load ruleset "org" from .*invalid\.yaml:[\s\S]*severity/,
    );
    await expect(RulesetService.fromConfig([{ name: 'org', path: missing, isDefault: true }])).rejects.toThrow(
      RulesetLoadError,
    );
  });

  describe('outside the package directory', () => {
    // npx runs the server from its own install, so configured rulesets usually live elsewhere.
    let dir: string;
    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openlint-mcp-'));
      fs.cpSync(path.join(FIXTURES, 'org'), dir, { recursive: true });
    });
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('loads a YAML ruleset with a custom function', async () => {
      const service = await RulesetService.fromConfig([
        { name: 'default', path: path.join(dir, '.openlint.yaml'), isDefault: true },
      ]);
      expect(await lintCodes(rulesetOf(service.resolve()))).toEqual(['org-title']);
    });

    // The ruleset migrator turns these aliases into imports of packages the bundler doesn't depend
    // on (openlint/openlint#53). They resolve because this server depends on them, as the CLI does.
    const ALIASES = Object.keys(RULESET_ALIASES);

    it.each([
      ['YAML', 'aliases.yaml', `extends: [${ALIASES.join(', ')}]\n`],
      ['JSON', 'aliases.json', JSON.stringify({ extends: ALIASES })],
    ])('loads a %s ruleset that extends each spectral: and openlint: alias', async (_kind, file, content) => {
      fs.writeFileSync(path.join(dir, file), content);
      const service = await RulesetService.fromConfig([
        { name: 'default', path: path.join(dir, file), isDefault: true },
      ]);
      const rules = Object.keys(rulesetOf(service.resolve()).rules);
      expect(rules).toEqual(expect.arrayContaining(['oas3-schema', 'asyncapi-schema', 'arazzo-document-schema']));
    });

    // A ruleset file loads the way the OpenLint CLI loads it, through the migrator. Each alias must
    // mean the same by name and in an inline ruleset, which the server resolves itself.
    it.each(ALIASES)('loads the same rules for %s from a file, by name and inline', async alias => {
      const file = path.join(dir, `${alias.replace(':', '-')}.yaml`);
      fs.writeFileSync(file, `extends: [${alias}]\n`);
      const service = await RulesetService.fromConfig([{ name: 'default', path: file, isDefault: true }]);
      const fromFile = summary(rulesetOf(service.resolve()));
      expect(fromFile.length).toBeGreaterThan(0);
      expect(summary(rulesetOf(service.resolve(alias)))).toEqual(fromFile);
      expect(summary(rulesetOf(service.loadInline(`extends: [${alias}]\n`)))).toEqual(fromFile);
    });

    it('loads a JS ruleset that imports a package ruleset and a custom function', async () => {
      const service = await RulesetService.fromConfig([
        { name: 'default', path: path.join(dir, 'ruleset.mjs'), isDefault: true },
      ]);
      const codes = await lintCodes(rulesetOf(service.resolve()));
      expect(codes).toContain('org-title');
      expect(codes).toContain('oas3-schema');
    });
  });
});

describe('resolve', () => {
  it('gives oas, asyncapi and arazzo the openlint: rulesets', () => {
    for (const [name, alias] of [
      ['oas', 'openlint:openapi'],
      ['asyncapi', 'openlint:asyncapi'],
      ['arazzo', 'openlint:arazzo'],
    ]) {
      expect(rulesetOf(fallback.resolve(name)).definition).toBe(rulesetOf(fallback.resolve(alias)).definition);
    }
  });

  it('keeps the spectral:oas rules that openlint:openapi leaves out', () => {
    const openlint = Object.keys(rulesetOf(fallback.resolve('openlint:openapi')).rules);
    const spectral = Object.keys(rulesetOf(fallback.resolve('spectral:oas')).rules);
    expect(spectral).toEqual(expect.arrayContaining(openlint));
    expect(spectral.filter(rule => !openlint.includes(rule)).sort()).toEqual([
      'contact-properties',
      'info-contact',
      'info-description',
      'info-license',
      'license-url',
      'openapi-tags-alphabetical',
      'operation-singular-tag',
      'operation-tags',
      'tag-description',
    ]);
  });

  it('finds configured rulesets, package rulesets and aliases by name', async () => {
    expect(rulesetOf(configured.resolve('default'))).toBe(rulesetOf(configured.resolve()));
    for (const name of ['oas', 'spectral:oas', 'openlint:openapi', ' oas ']) {
      expect(await lintCodes(rulesetOf(configured.resolve(name)))).toContain('oas3-schema');
    }
  });

  it('reports unknown names instead of parsing them as YAML', async () => {
    expect(issuesOf(configured.resolve('nope'))).toEqual([
      {
        message: expect.stringMatching(/^Unknown ruleset "nope"\. Use one of default, oas, asyncapi, arazzo/),
        path: [],
      },
    ]);
  });

  it('loads anything else as an inline ruleset', async () => {
    const ruleset = rulesetOf(configured.resolve('extends: [default]\n'));
    expect(await lintCodes(ruleset)).toEqual(['org-title']);
  });
});

describe('aliases in a redefined rule', () => {
  // `base-rule` checks a title, which neither place an alias can select has, so each diagnostic's
  // path shows which one the rule's `given` selected.
  const document = `openapi: 3.0.3
info: { version: "1", contact: {} }
paths:
  /a:
    get: { responses: { "200": { description: ok } } }
`;
  const then = '{ field: title, function: truthy }';
  const redefined = (alias: string) => `rules:\n  base-rule: { given: "#${alias}", severity: error, then: ${then} }\n`;
  const plain = (alias: string) => `aliases: { ${alias}: ["$.info.contact"] }\n`;
  const scoped = (alias: string, given: string) =>
    `aliases:\n  ${alias}: { targets: [{ formats: [oas3], given: ["${given}"] }] }\n`;

  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openlint-mcp-aliases-'));
    fs.writeFileSync(path.join(dir, 'base.yaml'), `aliases: { Subject: ["$.info"] }\n${redefined('Subject')}`);
    fs.writeFileSync(
      path.join(dir, 'scoped.yaml'),
      `formats: [oas3]\n${scoped('Subject', '$.info')}${redefined('Subject')}`,
    );
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const load = (name: string, file: string) =>
    RulesetService.fromConfig([{ name, path: path.join(dir, file), isDefault: true }]);

  /** The service for a ruleset file that extends `base` (a file next to it, or an alias). */
  const loadChild = (base: string, content: string) => {
    const target = base.includes(':') ? base : `./${base}.yaml`;
    fs.writeFileSync(path.join(dir, 'child.yaml'), `extends: ["${target}"]\n${content}`);
    return load('child', 'child.yaml');
  };

  /** The service an inline ruleset can extend `base` in. */
  const loadBase = (base: string) => (base.includes(':') ? fallback : load(base, `${base}.yaml`));

  /** The severity and path of each diagnostic of `rule`. */
  const selected = async (ruleset: Ruleset, rule = 'base-rule') => {
    const { diagnostics } = await lintDocument({ content: document, ruleset, groupBy: 'none', limit: 500 });
    return (diagnostics as FlatDiagnostic[])
      .filter(diagnostic => diagnostic.code === rule)
      .map(({ severity, path: at }) => `${severity} ${at.join('.')}`);
  };

  it.each([
    ["the redefining ruleset's alias of the same name", 'base', plain('Subject') + redefined('Subject')],
    ['an alias only the redefining ruleset declares', 'base', plain('Mine') + redefined('Mine')],
    ['an alias with formats', 'scoped', `formats: [oas3]\n${scoped('Mine', '$.info.contact')}${redefined('Mine')}`],
    ['a plain alias over one with formats', 'scoped', `formats: [oas3]\n${plain('Mine')}${redefined('Mine')}`],
  ])('select with %s, from a file and inline', async (_kind, base, content) => {
    const child = await loadChild(base, content);
    expect(await selected(rulesetOf(child.resolve()))).toEqual(['error info.contact']);
    const inline = (await loadBase(base)).loadInline(`extends: [${base}]\n${content}`);
    expect(await selected(rulesetOf(inline))).toEqual(['error info.contact']);
  });

  it('select in a redefined rule of a package ruleset, from a file and inline', async () => {
    const rule = 'operation-operationId';
    const content = `aliases: { Ops: ["$.paths[*][get]"] }\nrules:\n  ${rule}: { given: "#Ops", severity: error, then: { field: operationId, function: truthy } }\n`;
    const child = await loadChild('openlint:openapi', content);
    expect(await selected(rulesetOf(child.resolve()), rule)).toEqual(['error paths./a.get']);
    const inline = fallback.loadInline(`extends: ["openlint:openapi"]\n${content}`);
    expect(await selected(rulesetOf(inline), rule)).toEqual(['error paths./a.get']);
  });

  it("stay the extended ruleset's when only the severity changes", async () => {
    const content = `${plain('Subject')}rules: { base-rule: warn }\n`;
    const child = await loadChild('base', content);
    expect(await selected(rulesetOf(child.resolve()))).toEqual(['warn info']);
    const inline = (await loadBase('base')).loadInline(`extends: [base]\n${content}`);
    expect(await selected(rulesetOf(inline))).toEqual(['warn info']);
  });

  it('must be declared by the redefining ruleset', async () => {
    const message = 'Alias "Subject" does not exist';
    await expect(loadChild('base', redefined('Subject'))).rejects.toThrow(message);
    const content = `extends: [base]\n${redefined('Subject')}`;
    const service = await loadBase('base');
    const issue = { message, path: ['rules', 'base-rule', 'given'] };
    expect(issuesOf(service.loadInline(content))).toEqual([issue]);
    expect(service.validate(content)).toEqual({ valid: false, errors: [issue], warnings: [] });
  });

  it('select with the aliases of an override that redefines the rule', async () => {
    const override = (plain('Subject') + redefined('Subject')).replace(/^(?=.)/gm, '    ');
    const child = await loadChild('base', `overrides:\n  - files: ["*.yaml"]\n${override}`);
    expect(await selected(rulesetOf(child.resolve()))).toEqual(['error info.contact']);
  });

  it('leave the extended ruleset as it was', async () => {
    const service = await loadBase('base');
    const inline = service.loadInline(`extends: [base]\n${plain('Subject')}${redefined('Subject')}`);
    expect(await selected(rulesetOf(inline))).toEqual(['error info.contact']);
    expect(await selected(rulesetOf(service.resolve('base')))).toEqual(['error info']);
  });
});

describe('inline rulesets', () => {
  const needDescription =
    'rules:\n  need-description:\n    given: $.info\n    then: { field: description, function: truthy }\n';

  it('loads rules that use built-in functions, from YAML or JSON', async () => {
    expect(await lintCodes(rulesetOf(fallback.loadInline(needDescription)))).toEqual(['need-description']);
    const json = JSON.stringify({
      rules: { r: { given: '$.info', then: { field: 'description', function: 'truthy' } } },
    });
    expect(await lintCodes(rulesetOf(fallback.loadInline(json)))).toEqual(['r']);
  });

  it.each(['spectral:oas', 'openlint:openapi', 'oas'])(
    'extends %s, even when other rulesets are configured',
    async name => {
      const ruleset = rulesetOf(configured.loadInline(`extends: ["${name}"]\nrules:\n  oas3-schema: off\n`));
      const codes = await lintCodes(ruleset);
      expect(codes).toContain('oas3-api-servers');
      expect(codes).not.toContain('oas3-schema');
    },
  );

  it('extends a configured ruleset, keeping its custom functions', async () => {
    // The configured ruleset is reused as loaded at startup: its files aren't read again.
    const readFile = vi.spyOn(fs.promises, 'readFile');
    for (const extendsValue of ['default', '[default]', '[[default, recommended]]']) {
      const ruleset = rulesetOf(configured.loadInline(`extends: ${extendsValue}\n${needDescription}`));
      expect((await lintCodes(ruleset)).sort()).toEqual(['need-description', 'org-title']);
    }
    expect(readFile).not.toHaveBeenCalled();
  });

  it('extends a configured JS ruleset, keeping its imports and custom functions', async () => {
    const js = await RulesetService.fromConfig([
      { name: 'js', path: path.join(FIXTURES, 'org', 'ruleset.mjs'), isDefault: true },
    ]);
    const codes = await lintCodes(rulesetOf(js.loadInline('extends: [js]\nrules:\n  info-contact: off\n')));
    expect(codes).toContain('org-title');
    expect(codes).toContain('oas3-schema');
    expect(codes).not.toContain('info-contact');
  });

  it.each([
    ['oas3', 'OpenAPI 3.x'],
    ['oas3.1', 'OpenAPI 3.1.x'],
    ['OAS3_1', 'OpenAPI 3.1.x'],
    ['oas3.2', 'OpenAPI 3.2.x'],
    ['asyncapi2', 'AsyncAPI 2.x'],
    ['aas3', 'AsyncAPI 3.x'],
    ['arazzo1.0', 'Arazzo 1.0.x'],
    ['json-schema-draft7', 'JSON Schema Draft 7'],
  ])('resolves format %s against @openlint/openlint-formats', async (name, displayName) => {
    const content = `formats: [${JSON.stringify(name)}]\n${needDescription}`;
    const ruleset = rulesetOf(fallback.loadInline(content));
    expect([...ruleset.formats].map(format => format.displayName)).toEqual([displayName]);
  });

  it('can turn off a rule of the ruleset it extends', async () => {
    const ruleset = rulesetOf(configured.loadInline('extends: [default]\nrules:\n  org-title: off\n'));
    expect(await lintCodes(ruleset)).toEqual([]);
  });

  it('rejects overrides, whose files patterns have no ruleset file to be relative to', async () => {
    const content = 'overrides:\n  - files: ["**"]\n    extends: [default]\n';
    expect(issuesOf(configured.loadInline(content))).toEqual([
      { message: expect.stringMatching(/^Inline rulesets can't use overrides/), path: ['overrides'] },
    ]);
  });

  describe('rejected before anything is loaded', () => {
    const rejects = async (content: string, path: (string | number)[], message: RegExp) => {
      const readFile = vi.spyOn(fs.promises, 'readFile');
      const issues = issuesOf(configured.loadInline(content));
      expect(issues).toContainEqual({ message: expect.stringMatching(message), path });
      expect(readFile).not.toHaveBeenCalled();
    };

    it('custom functions, at the top level and in overrides', async () => {
      const rule = 'rules:\n  r: { given: $, then: { function: myFn } }\n';
      await rejects(`functions: [myFn]\n${rule}`, ['functions'], /can't declare custom functions/);
      await rejects(`functionsDir: ./fns\n${rule}`, ['functionsDir'], /can't declare custom functions/);
      await rejects(
        'overrides:\n  - files: ["**"]\n    functions: [myFn]\n    rules: {}\n',
        ['overrides', 0, 'functions'],
        /can't declare custom functions/,
      );
    });

    const forbidden = [
      'https://example.com/ruleset.yaml',
      './ruleset.yaml',
      '../ruleset.yaml',
      '/etc/ruleset.yaml',
      'C:\\rules\\ruleset.yaml',
      '@acme/openlint-ruleset',
      'acme-ruleset',
      'constructor',
      'toString',
      '__proto__',
    ];

    it.each(forbidden)('extends %s, in every shape', async name => {
      const quoted = JSON.stringify(name);
      await rejects(`extends: ${quoted}\n`, ['extends'], /can't extend/);
      await rejects(`extends: [${quoted}]\n`, ['extends', 0], /can't extend/);
      await rejects(`extends: [[${quoted}, all]]\n`, ['extends', 0, 0], /can't extend/);
      await rejects(
        `overrides:\n  - files: ["**"]\n    extends: [${quoted}]\n`,
        ['overrides', 0, 'extends', 0],
        /can't extend/,
      );
    });

    // Only names exported by @openlint/openlint-formats pass.
    it.each(['bogus', 'asyncapi3', 'arazzo1', 'oas3.9', 'detectDialect', '../formats', 'oas3; void 0', ''])(
      'format %j, wherever formats appear',
      async name => {
        const quoted = JSON.stringify(name);
        const rule = 'r: { given: $, then: { function: truthy } }';
        await rejects(`formats: [${quoted}]\nrules:\n  ${rule}\n`, ['formats', 0], /Unknown format/);
        await rejects(
          `rules:\n  r: { given: $, formats: [oas3, ${quoted}], then: { function: truthy } }\n`,
          ['rules', 'r', 'formats', 1],
          /Unknown format/,
        );
        await rejects(
          `overrides:\n  - files: ["**"]\n    formats: [${quoted}]\n    rules:\n      ${rule}\n`,
          ['overrides', 0, 'formats', 0],
          /Unknown format/,
        );
        await rejects(
          `aliases:\n  A:\n    targets:\n      - formats: [${quoted}]\n        given: ["$.info"]\nrules:\n  ${rule}\n`,
          ['aliases', 'A', 'targets', 0, 'formats', 0],
          /Unknown format/,
        );
      },
    );

    it('JSONPath filter and script expressions, wherever paths appear', async () => {
      const message = /can't use JSONPath filter or script expressions/;
      const then = 'then: { function: truthy }';
      await rejects(`rules:\n  r: { given: "$..[?(@.type)]", ${then} }\n`, ['rules', 'r', 'given'], message);
      await rejects(
        `rules:\n  r: { given: ["$.info", "$..[(@.length-1)]"], ${then} }\n`,
        ['rules', 'r', 'given', 1],
        message,
      );
      await rejects(
        'rules:\n  r: { given: $, then: [{ function: truthy }, { field: "$..[?(@)]", function: truthy }] }\n',
        ['rules', 'r', 'then', 1, 'field'],
        message,
      );
      await rejects(
        `aliases:\n  A: ["$..[?(@.x)]"]\nrules:\n  r: { given: "#A", ${then} }\n`,
        ['aliases', 'A', 0],
        message,
      );
      await rejects(
        `aliases:\n  A:\n    targets:\n      - formats: [oas3]\n        given: ["$..[?(@.x)]"]\nrules:\n  r: { given: "#A", ${then} }\n`,
        ['aliases', 'A', 'targets', 0, 'given', 0],
        message,
      );
    });

    it('non-string formats', async () => {
      await rejects(
        'formats: [42]\nrules:\n  r: { given: $, then: { function: truthy } }\n',
        ['formats', 0],
        /Unknown format 42/,
      );
    });

    it.each(['spectral:bogus', 'openlint:oas', 'spectral:'])('unknown alias %s', async name => {
      await rejects(`extends: [${JSON.stringify(name)}]\n`, ['extends', 0], /Unknown ruleset alias/);
    });

    it.each(['notAFunction', '../functions/x', './x.js', 'constructor'])('function %s', async name => {
      await rejects(
        `rules:\n  r: { given: $, then: [{ function: truthy }, { function: ${JSON.stringify(name)} }] }\n`,
        ['rules', 'r', 'then', 1, 'function'],
        /Unknown function/,
      );
    });

    it('invalid rulesets and YAML', async () => {
      await rejects(
        'rules:\n  r: { given: $, severity: loud, then: { function: truthy } }\n',
        ['rules', 'r', 'severity'],
        /has to be one of/,
      );
      await rejects('{}', [], /must have rules or extends or overrides/);
      await rejects('rules: [1\n', [], /Invalid YAML\/JSON at line/);
      await rejects('- a\n- b\n', [], /must be a YAML or JSON object/);
    });
  });
});

describe('validate', () => {
  it('accepts a valid ruleset', async () => {
    expect(fallback.validate('extends: [spectral:oas]\nrules:\n  info-contact: off\n')).toEqual({
      valid: true,
      errors: [],
      warnings: [],
    });
    expect(configured.validate('extends: [default]\nrules:\n  org-title: warn\n')).toEqual({
      valid: true,
      errors: [],
      warnings: [],
    });
  });

  it('accepts plain JSONPath, and filter expressions with a warning for inline use', async () => {
    const plain =
      'aliases:\n  A: ["$.paths[*][*]"]\nrules:\n  r: { given: ["$.info", "$..description", "#A"], then: { field: name, function: truthy } }\n';
    expect(fallback.validate(plain)).toEqual({ valid: true, errors: [], warnings: [] });
    expect(fallback.validate('rules:\n  r: { given: "$..[?(@.type)]", then: { function: truthy } }\n')).toMatchObject({
      valid: true,
      warnings: [{ path: ['rules', 'r', 'given'] }],
    });
  });

  it('still checks rule overrides when the ruleset has warnings', async () => {
    const filter = '  r: { given: "$..[?(@.x)]", then: { function: truthy } }\n';
    expect(fallback.validate(`extends: [oas]\nrules:\n  no-such-rule: off\n${filter}`)).toEqual({
      valid: false,
      errors: [{ message: 'Cannot extend non-existing rule: "no-such-rule"', path: ['rules', 'no-such-rule'] }],
      warnings: [expect.objectContaining({ path: ['rules', 'r', 'given'] })],
    });
    // An extends entry that can't be loaded here may define the rule, so there's nothing to report.
    expect(fallback.validate(`extends: [./base.yaml]\nrules:\n  no-such-rule: off\n${filter}`)).toMatchObject({
      valid: true,
      errors: [],
    });
  });

  it('accepts overrides, with a warning for inline use', async () => {
    const result = configured.validate('overrides:\n  - files: ["**/*.json"]\n    rules:\n      org-title: off\n');
    expect(result).toMatchObject({ valid: true, errors: [], warnings: [{ path: ['overrides'] }] });
  });

  it('accepts custom functions and file extends, with warnings for inline use', async () => {
    const result = fallback.validate(
      'extends: [./base.yaml]\nfunctions: [hasTitle]\nrules:\n  r: { given: $.info, then: { function: hasTitle } }\n',
    );
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings.map(warning => warning.path)).toEqual([['functions'], ['extends', 0]]);
  });

  it('reports formats that @openlint/openlint-formats does not export', async () => {
    const result = fallback.validate(
      'formats: [oas3.1, asyncapi3]\nrules:\n  r: { given: $, then: { function: truthy } }\n',
    );
    expect(result).toMatchObject({ valid: false, errors: [{ path: ['formats', 1] }] });
  });

  it('reports functions that are neither built in nor declared', async () => {
    const result = fallback.validate(
      'functions: [hasTitle]\nrules:\n  r: { given: $, then: { function: hasTittle } }\n',
    );
    expect(result).toMatchObject({ valid: false, errors: [{ path: ['rules', 'r', 'then', 'function'] }] });
  });

  it('reports schema errors, unknown aliases and parse errors', async () => {
    const severity = fallback.validate('rules:\n  r: { given: $, severity: loud, then: { function: truthy } }\n');
    expect(severity).toMatchObject({ valid: false, errors: [{ path: ['rules', 'r', 'severity'] }] });
    expect(fallback.validate('extends: [spectral:bogus]\n')).toMatchObject({
      valid: false,
      errors: [{ path: ['extends', 0] }],
    });
    expect(fallback.validate('{}')).toMatchObject({ valid: false, errors: [{ path: [] }] });
    expect(fallback.validate('rules: [1\n').valid).toBe(false);
  });

  it("doesn't load configured rulesets again, and checks rule overrides against them", async () => {
    const readFile = vi.spyOn(fs.promises, 'readFile');
    expect(configured.validate('extends: [default]\nrules:\n  org-title: off\n')).toMatchObject({ valid: true });
    expect(configured.validate('extends: [[default, all], oas]\nrules:\n  operation-operationId: off\n')).toMatchObject(
      { valid: true },
    );
    expect(configured.validate('extends: [default]\nrules:\n  no-such-rule: off\n')).toEqual({
      valid: false,
      errors: [{ message: 'Cannot extend non-existing rule: "no-such-rule"', path: expect.any(Array) }],
      warnings: [],
    });
    expect(readFile).not.toHaveBeenCalled();
  });

  it('does not read files', async () => {
    const readFile = vi.spyOn(fs.promises, 'readFile');
    fallback.validate('extends: [/etc/passwd]\nfunctionsDir: /tmp\nrules: {}\n');
    expect(readFile).not.toHaveBeenCalled();
  });
});

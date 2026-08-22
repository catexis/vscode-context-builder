import * as assert from 'assert';
import ignore from 'ignore';
import { SelectionMatcher } from '../core/SelectionMatcher';
import { applyToggles } from '../core/SelectionEditor';
import { Profile } from '../types/config';

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    name: 'test',
    description: '',
    outputFile: '.context/context.md',
    include: ['src/**/*.ts'],
    exclude: ['src/generated/**'],
    forceInclude: [],
    options: {
      useGitIgnore: true,
      removeComments: false,
      showTokenCount: false,
      showFileTree: false,
      preamble: '',
      outputFormat: 'markdown',
    },
    ...overrides,
  };
}

suite('SelectionMatcher', () => {
  test('include/exclude/force precedence matches the resolver', () => {
    const matcher = new SelectionMatcher(makeProfile({ forceInclude: ['src/generated/api.ts'] }), null);

    assert.strictEqual(matcher.isFileIncluded('src/main.ts'), true);
    assert.strictEqual(matcher.isFileIncluded('src/main.js'), false);
    assert.strictEqual(matcher.isFileIncluded('src/generated/types.ts'), false);
    assert.strictEqual(matcher.isFileIncluded('src/generated/api.ts'), true);
  });

  test('gitignored files are dropped unless force-included', () => {
    const gitIgnore = ignore().add('src/secret.ts\n');
    const matcher = new SelectionMatcher(makeProfile(), gitIgnore);
    const forced = new SelectionMatcher(makeProfile({ forceInclude: ['src/secret.ts'] }), gitIgnore);

    assert.strictEqual(matcher.isFileIncluded('src/secret.ts'), false);
    assert.strictEqual(forced.isFileIncluded('src/secret.ts'), true);
  });

  test('the output file is never part of its own context', () => {
    const matcher = new SelectionMatcher(makeProfile({ include: ['**/*'], outputFile: 'out.md' }), null);
    assert.strictEqual(matcher.isFileIncluded('out.md'), false);
  });

  test('hardcoded excludes resolve node_modules without walking it', () => {
    const matcher = new SelectionMatcher(makeProfile({ include: ['**/*'] }), null);
    assert.strictEqual(matcher.fastDirState('node_modules'), 'unchecked');
    assert.strictEqual(matcher.fastDirState('node_modules/left-pad'), 'unchecked');
  });

  test('a force pattern inside an excluded directory forces a content check', () => {
    const matcher = new SelectionMatcher(
      makeProfile({ include: ['**/*'], forceInclude: ['node_modules/left-pad/index.js'] }),
      null,
    );
    assert.strictEqual(matcher.fastDirState('node_modules'), null);
  });

  test('a force pattern covering a directory short-circuits to checked', () => {
    const matcher = new SelectionMatcher(makeProfile({ forceInclude: ['docs/**'] }), null);
    assert.strictEqual(matcher.fastDirState('docs'), 'checked');
    assert.strictEqual(matcher.fastDirState('docs/api'), 'checked');
  });

  test('directories no include pattern can reach are unchecked', () => {
    const matcher = new SelectionMatcher(makeProfile(), null);
    assert.strictEqual(matcher.fastDirState('assets'), 'unchecked');
    assert.strictEqual(matcher.fastDirState('src'), null);
  });
});

suite('applyToggles', () => {
  test('checking an unlisted file adds it to include', () => {
    const result = applyToggles(makeProfile(), null, [{ relPath: 'README.md', isDirectory: false, selected: true }]);

    assert.deepStrictEqual(result.include, ['src/**/*.ts', 'README.md']);
    assert.deepStrictEqual(result.blocked, []);
  });

  test('exclude is never written', () => {
    const result = applyToggles(makeProfile(), null, [{ relPath: 'README.md', isDirectory: false, selected: true }]);
    assert.ok(!('exclude' in result));
  });

  test('a gitignored file goes to forceInclude, not include', () => {
    const gitIgnore = ignore().add('secrets.env\n');
    const result = applyToggles(makeProfile(), gitIgnore, [
      { relPath: 'secrets.env', isDirectory: false, selected: true },
    ]);

    assert.deepStrictEqual(result.include, ['src/**/*.ts']);
    assert.deepStrictEqual(result.forceInclude, ['secrets.env']);
  });

  test('a file under an exclude pattern goes to forceInclude', () => {
    const result = applyToggles(makeProfile(), null, [
      { relPath: 'src/generated/api.ts', isDirectory: false, selected: true },
    ]);

    assert.deepStrictEqual(result.include, ['src/**/*.ts']);
    assert.deepStrictEqual(result.forceInclude, ['src/generated/api.ts']);
  });

  test('an excluded folder goes to forceInclude as one pattern', () => {
    const result = applyToggles(makeProfile(), null, [{ relPath: 'node_modules', isDirectory: true, selected: true }]);

    assert.deepStrictEqual(result.include, ['src/**/*.ts']);
    assert.deepStrictEqual(result.forceInclude, ['node_modules/**']);
  });

  test('unchecking removes a forceInclude entry too', () => {
    const profile = makeProfile({ forceInclude: ['src/generated/api.ts'] });
    const result = applyToggles(profile, null, [
      { relPath: 'src/generated/api.ts', isDirectory: false, selected: false },
    ]);

    assert.deepStrictEqual(result.forceInclude, []);
    assert.deepStrictEqual(result.blocked, []);
  });

  test('checking an already included file changes nothing', () => {
    const result = applyToggles(makeProfile(), null, [{ relPath: 'src/main.ts', isDirectory: false, selected: true }]);

    assert.deepStrictEqual(result.include, ['src/**/*.ts']);
  });

  test('unchecking removes the path from include', () => {
    const profile = makeProfile({ include: ['src/main.ts', 'README.md'] });
    const result = applyToggles(profile, null, [{ relPath: 'README.md', isDirectory: false, selected: false }]);

    assert.deepStrictEqual(result.include, ['src/main.ts']);
    assert.deepStrictEqual(result.blocked, []);
  });

  test('a path kept by a broader glob is reported instead of excluded', () => {
    const result = applyToggles(makeProfile(), null, [{ relPath: 'src/main.ts', isDirectory: false, selected: false }]);

    assert.deepStrictEqual(result.include, ['src/**/*.ts']);
    assert.deepStrictEqual(result.blocked, [{ relPath: 'src/main.ts', patterns: ['src/**/*.ts'] }]);
  });

  test('a folder is written as a single pattern and supersedes its children', () => {
    const profile = makeProfile({ include: ['docs/intro.md', 'docs/api/spec.md', 'README.md'] });
    const result = applyToggles(profile, null, [{ relPath: 'docs', isDirectory: true, selected: true }]);

    assert.deepStrictEqual(result.include, ['README.md', 'docs/**']);
  });

  test('unchecking a folder drops it and everything listed below it', () => {
    const profile = makeProfile({ include: ['docs/**', 'docs/api/spec.md', 'README.md'] });
    const result = applyToggles(profile, null, [{ relPath: 'docs', isDirectory: true, selected: false }]);

    assert.deepStrictEqual(result.include, ['README.md']);
    assert.deepStrictEqual(result.blocked, []);
  });

  test('toggles are applied in order against the running result', () => {
    const result = applyToggles(makeProfile({ include: [] }), null, [
      { relPath: 'docs', isDirectory: true, selected: true },
      { relPath: 'docs/private', isDirectory: true, selected: false },
    ]);

    assert.deepStrictEqual(result.include, ['docs/**']);
    assert.deepStrictEqual(result.blocked, [{ relPath: 'docs/private', patterns: ['docs/**'] }]);
  });
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const ts = require('typescript');

function load(path, dependencies) {
  const compiled = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const context = { exports: {}, require: (name) => dependencies[name] || {} };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const theme = load('src/ui/theme.ts', {
  'react-native': { Platform: { select: (options) => options.web }, StyleSheet: { hairlineWidth: 1 } },
});
const { themes } = theme;
const { readAppearancePreference, resolveAppearance } = load('src/ui/ThemeProvider.tsx', {
  react: { createContext: () => ({}) }, './theme': { themes },
});

function renderOutingFeedback(state, outing, sharedId) {
  const React = require('react');
  const nativeWeb = require('react-native-web');
  const { renderToStaticMarkup } = require('react-dom/server');
  const themeProvider = { useTheme: () => ({ theme: themes.light }), useThemedStyles: () => ({}) };
  const dependencies = { react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'react-native': nativeWeb, './theme': theme, './ThemeProvider': themeProvider };
  const { OutingFeedback } = load('src/ui/OutingFeedback.tsx', {
    ...dependencies,
    './primitives': load('src/ui/primitives.tsx', dependencies),
    './OutingActionSummary': load('src/ui/OutingActionSummary.tsx', dependencies),
    '../data/sharedPlans': load('src/data/sharedPlans.ts', { '../domain/itinerary': load('src/domain/itinerary.ts', {}) }),
    '../data/accountStorage': { getAlphaAccount: () => ({ email: 'viewer@example.test' }) },
    react: { ...React, useEffect() {}, useState: (initial) => [initial === null ? state : initial, () => {}] },
  });
  return renderToStaticMarkup(React.createElement(OutingFeedback, { outing, sharedId, onFavorite() {} }));
}

test('a reopened outing exposes its saved feedback with a checked radio and a visible checkmark', () => {
  const outing = { title: 'Dinner walk', dateLabel: 'Jun 5, 2027', groupLabel: 'You and Sam' };
  for (const feedback of [null, 'more', 'different']) {
    const saved = { completed: true, owner: true, stops: [], feedback };
    const markup = renderOutingFeedback(saved, outing);
    for (const value of [outing.title, outing.dateLabel, outing.groupLabel]) assert.ok(markup.includes(value));
    assert.match(markup, /role="radiogroup"/);
    for (const [value, label] of [['more', 'More like this'], ['different', 'Something different']]) {
      const startTag = markup.match(new RegExp('<[^>]+aria-label="' + label + '"[^>]*>'))[0];
      assert.match(startTag, /role="radio"/);
      assert.ok(startTag.includes('aria-checked="' + (value === feedback) + '"'));
      assert.equal(markup.includes('✓ ' + label), value === feedback);
    }
  }
});

test('feedback reached from a private save shows the linked shared outing and its actual group', () => {
  const sharedContext = { title: 'Dinner walk', dateStart: '2027-06-18', dateEnd: '2027-06-19',
    people: ['viewer@example.test', 'guest@example.test'] };
  const fallback = { title: 'Dinner walks', dateLabel: 'Jun 5, 2027', groupLabel: 'Private family group' };
  const state = { completed: true, owner: true, stops: [{ id: 'place', title: 'Park' }], sharedContext };
  const markup = renderOutingFeedback(state, fallback);
  for (const text of [sharedContext.title, '18', '19', 'guest@example.test', 'Favorite this place']) assert.ok(markup.includes(text), text);
  for (const text of Object.values(fallback)) assert.ok(!markup.includes(text), text);
  assert.doesNotMatch(renderOutingFeedback({ ...state, sharedContext: null }), /Something different|Favorite this place/);
});

test('an open shared feedback panel follows the refreshed plan details', () => {
  const cached = { title: 'Saturday lunch', dateStart: '2026-12-12', people: ['viewer@example.test'] };
  const state = { completed: true, owner: true, stops: [], sharedContext: cached };
  const current = { title: 'Sunday lunch', dateLabel: 'Dec 13, 2026', groupLabel: 'You, guest@example.test' };
  const markup = renderOutingFeedback(state, current, 'shared-outing');
  for (const label of Object.values(current)) assert.ok(markup.includes(label), label);
  assert.ok(!markup.includes(cached.title));
});

test('new, missing and invalid saved preferences default to System', () => {
  for (const value of [undefined, null, '', 'auto', 'sepia', '{}', 1, false]) assert.equal(readAppearancePreference(value), 'system');
  for (const value of ['system', 'light', 'dark', 'sage']) assert.equal(readAppearancePreference(value), value);
});

test('System follows changes while manual themes remain fixed', () => {
  for (const device of ['light', 'dark', null, undefined]) {
    assert.equal(resolveAppearance('system', device), device === 'dark' ? 'dark' : 'light');
    assert.equal(resolveAppearance('light', device), 'light');
    assert.equal(resolveAppearance('dark', device), 'dark');
    assert.equal(resolveAppearance('sage', device), 'sage');
  }
  assert.equal(resolveAppearance('system', 'light'), 'light');
  assert.equal(resolveAppearance('system', 'dark'), 'dark');
  assert.equal(resolveAppearance('system', 'light'), 'light');
});

function luminance(hex) {
  const parts = hex.slice(1).match(/../g).map((part) => parseInt(part, 16) / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return parts[0] * 0.2126 + parts[1] * 0.7152 + parts[2] * 0.0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}
test('all three palettes cover UI tokens and keep text and navigation readable', () => {
  assert.deepEqual(Object.keys(themes.light.colors).sort(), Object.keys(themes.dark.colors).sort());
  for (const theme of Object.values(themes)) {
    assert.deepEqual(Object.keys(theme.colors).sort(), Object.keys(themes.light.colors).sort());
    assert.ok(contrast(theme.navigation.activeForeground, theme.navigation.activeBackground) >= 4.5, `${theme.name} selected navigation`);
    assert.ok(contrast(theme.navigation.inactiveForeground, theme.navigation.background) >= 4.5, `${theme.name} inactive navigation`);
    assert.ok(contrast(theme.navigation.createForeground, theme.navigation.createBackground) >= 4.5, `${theme.name} create button`);
    for (const surface of ['background', 'surface', 'surfaceRaised', 'surfaceMuted', 'surfaceInteractive']) {
      for (const text of ['textPrimary', 'textSecondary', 'textTertiary']) {
        assert.ok(contrast(theme.colors[text], theme.colors[surface]) >= 4.5, `${theme.mode} ${text} on ${surface}`);
      }
    }
    for (const [name, tone] of Object.entries(theme.semanticTones)) {
      assert.ok(contrast(tone.foreground, tone.solid) >= 4.5, `${theme.mode} ${name} button text`);
      assert.ok(contrast(tone.accent, tone.soft) >= 4.5, `${theme.mode} ${name} accent on soft surface`);
      if (tone.surface) assert.ok(contrast(tone.accent, tone.surface) >= 4.5, `${theme.mode} ${name} accent on card`);
    }
  }
});

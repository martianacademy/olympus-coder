// Unit tests: keyword search over MCP tools and skills for "tools on demand" (src/shared/toolSearch.ts).
// Run: node tests/toolSearch.unit.mjs   (Node ≥ 23 strips the TypeScript types itself; no Electron needed)
import assert from 'node:assert/strict';

const { searchDocs, tokenize } = await import('../src/shared/toolSearch.ts');

let pass = 0;
const test = (name, fn) => {
  fn();
  pass++;
  console.log(`ok - ${name}`);
};

const tool = (group, name, description, params = []) => ({ id: `${group}__${name}`, kind: 'tool', group, name, description, params });
const DOCS = [
  tool('chrome-devtools', 'take_screenshot', 'Take a screenshot of the page or element.', ['format', 'fullPage', 'uid']),
  tool('chrome-devtools', 'navigate_page', 'Navigates the currently selected page to a URL.', ['url', 'type']),
  tool('chrome-devtools', 'click', 'Clicks on the provided element', ['uid', 'dblClick']),
  tool('chrome-devtools', 'list_pages', 'Get a list of pages open in the browser.'),
  tool('deepwiki', 'ask_question', 'Ask any question about a GitHub repository and get an AI-powered, context-grounded response.', ['repoName', 'question']),
  tool('deepwiki', 'read_wiki_structure', 'Get a list of documentation topics for a GitHub repository.', ['repoName']),
  tool('product-hunt', 'search_products', 'Search Product Hunt products by name, topic or category.', ['query']),
  tool('product-hunt', 'get_product_leaderboard', "Today's top launches on Product Hunt, ranked by votes.", ['date']),
  { id: 'skill:research', kind: 'skill', group: 'research', name: 'research', description: 'Deep research: gather sources, cross-check facts and write a cited report.', params: [] },
];
const top = (q, n = 1) => searchDocs(DOCS, q, n).map((h) => h.doc.id);

test('names split on camelCase, snake_case and kebab-case; plurals and -ing are trimmed', () => {
  assert.deepEqual(tokenize('takeScreenshot take_screenshots chrome-devtools'), ['take', 'screenshot', 'take', 'screenshot', 'chrome', 'devtool']);
  assert.deepEqual(tokenize('Navigating the pages'), ['navigat', 'page']);
});

test('finds the right tool from plain words', () => {
  assert.deepEqual(top('screenshot of a web page'), ['chrome-devtools__take_screenshot']);
  // "open … browser" also fits list_pages; the agent gets the top 10 and picks, so the top 2 is enough here.
  assert.ok(top('open a url in the browser', 2).includes('chrome-devtools__navigate_page'));
  assert.deepEqual(top('question about a github repo docs'), ['deepwiki__ask_question']);
  assert.deepEqual(top("today's top launches"), ['product-hunt__get_product_leaderboard']);
});

test('skills are searched with the tools', () => {
  assert.deepEqual(top('write a research report with sources'), ['skill:research']);
});

test('the server name counts: "deepwiki" lists its tools first', () => {
  assert.deepEqual(top('deepwiki', 2).sort(), ['deepwiki__ask_question', 'deepwiki__read_wiki_structure']);
});

test('no shared word → nothing; limit is kept', () => {
  assert.deepEqual(searchDocs(DOCS, 'xyzzy quux'), []);
  assert.deepEqual(searchDocs(DOCS, 'the of a'), []);
  assert.equal(searchDocs(DOCS, 'page', 2).length, 2);
});

console.log(`\ntoolSearch suite: ${pass} passed.`);

import assert from 'node:assert/strict';
import test from 'node:test';
import { SITE_ISSUE_CATEGORIES, SITE_ISSUE_SHEET_HEADERS, categorizeSiteIssue, changedSiteIssueCategories, siteIssueRows } from './site-issues.js';

test('categorizes Site Check issues into the dashboard filter groups', () => {
  assert.deepEqual(SITE_ISSUE_CATEGORIES, [
    'Homepage load time',
    'Homepage availability',
    'News',
    'Contact'
  ]);
  assert.equal(categorizeSiteIssue('Main website is slow (9000 ms).'), 'Homepage load time');
  assert.equal(categorizeSiteIssue('Main website HTTP 500.'), 'Homepage availability');
  assert.equal(categorizeSiteIssue('Mobile News: Not added.'), 'News');
  assert.equal(categorizeSiteIssue('Desktop Contact: HTTP 404.'), 'Contact');
  assert.equal(categorizeSiteIssue('An unrelated warning.'), null);
});

test('finds issue tabs affected by a new result, including categories that should be cleared', () => {
  assert.deepEqual([...changedSiteIssueCategories(
    { issues: ['Desktop News: Not found.', 'Desktop Contact: HTTP 404.'] },
    { issues: ['Desktop Contact: HTTP 404.'] }
  )], ['News', 'Contact']);
  assert.deepEqual([...changedSiteIssueCategories(
    { issues: ['Desktop News: Not found.'] },
    { issues: ['Desktop News: HTTP 404.'] }
  )], ['News']);
  assert.deepEqual([...changedSiteIssueCategories({ issues: [] }, { issues: ['Unrelated warning.'] })], []);
});

test('builds ordered category rows, combines duplicate issues, and excludes paused or resolved sites', () => {
  const websites = [
    {
      name: 'Later',
      url: 'https://later.example',
      sortOrder: 2,
      lastCheck: { status: 'warning', issues: ['Desktop News: Not added.'] }
    },
    {
      name: 'Paused',
      url: 'https://paused.example',
      active: false,
      sortOrder: 0,
      lastCheck: { status: 'warning', issues: ['Desktop News: Not added.'] }
    },
    {
      name: 'First',
      url: 'https://first.example',
      sortOrder: 1,
      lastCheck: {
        status: 'critical',
        finishedAt: '2026-12-13T10:00:00.000Z',
        issues: ['Desktop News: Not added.', 'Mobile News: HTTP 404.', 'Desktop Contact: Missing.']
      }
    },
    {
      name: 'Resolved',
      url: 'https://resolved.example',
      sortOrder: 3,
      lastCheck: { status: 'healthy', issues: [] }
    }
  ];

  assert.deepEqual(SITE_ISSUE_SHEET_HEADERS, [
    'Website URL',
    'Check Status',
    'Issue Details',
    'Last Checked'
  ]);
  assert.deepEqual(siteIssueRows(websites, 'News'), [
    ['https://first.example', 'critical', 'Desktop News: Not added.; Mobile News: HTTP 404.', '2026-12-13T10:00:00.000Z'],
    ['https://later.example', 'warning', 'Desktop News: Not added.', '']
  ]);
  assert.deepEqual(siteIssueRows(websites, 'Contact'), [
    ['https://first.example', 'critical', 'Desktop Contact: Missing.', '2026-12-13T10:00:00.000Z']
  ]);
  assert.throws(() => siteIssueRows(websites, 'All results'), /valid Site Check issue category/);
});

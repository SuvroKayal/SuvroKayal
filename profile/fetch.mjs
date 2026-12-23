import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(__dirname, 'config.json');
const DATA_DIR = path.join(__dirname, 'data');
const OUTPUT_PATH = path.join(DATA_DIR, 'github.json');
const GRAPHQL_ENDPOINT = 'https://api.github.com/graphql';

const USER_SUMMARY_QUERY = `
query($login: String!) {
  user(login: $login) {
    login
    name
    followers {
      totalCount
    }
    repositories(ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
      totalCount
    }
    pullRequests {
      totalCount
    }
    issues {
      totalCount
    }
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks {
          firstDay
          contributionDays {
            date
            contributionCount
            weekday
            color
          }
        }
      }
    }
  }
}
`;

const REPOS_PAGE_QUERY = `
query($login: String!, $after: String) {
  user(login: $login) {
    repositories(
      ownerAffiliations: OWNER
      isFork: false
      privacy: PUBLIC
      first: 100
      after: $after
      orderBy: { field: UPDATED_AT, direction: DESC }
    ) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        name
        stargazerCount
        forkCount
        isArchived
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
          edges {
            size
            node {
              name
              color
            }
          }
        }
      }
    }
  }
}
`;

async function loadConfig() {
  const raw = await fs.readFile(CONFIG_PATH, 'utf8');
  return JSON.parse(raw);
}

async function readExistingCache() {
  try {
    const raw = await fs.readFile(OUTPUT_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (validateData(parsed)) {
      return parsed;
    }
  } catch {
    // No existing cache or unreadable cache.
  }
  return null;
}

async function graphqlRequest(token, query, variables, attempt = 1) {
  const response = await fetch(GRAPHQL_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'SuvroKayal-Profile-Cards/1.0'
    },
    body: JSON.stringify({ query, variables })
  });

  if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
    if (attempt < 3) {
      const retryAfter = Number(response.headers.get('retry-after')) || attempt * 2;
      await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
      return graphqlRequest(token, query, variables, attempt + 1);
    }
  }

  const remaining = response.headers.get('x-ratelimit-remaining');
  if (remaining === '0') {
    const reset = response.headers.get('x-ratelimit-reset');
    throw new Error(`GitHub API rate limit exhausted (resets at ${reset || 'unknown'}).`);
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`GitHub GraphQL HTTP ${response.status}: ${body.slice(0, 300)}`);
  }

  const json = await response.json();
  if (Array.isArray(json.errors) && json.errors.length > 0) {
    const messages = json.errors.map((e) => e.message).join('; ');
    throw new Error(`GitHub GraphQL errors: ${messages}`);
  }
  if (!json.data) {
    throw new Error('GitHub GraphQL returned an empty data payload.');
  }
  return json.data;
}

function computeStreaks(days) {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  let longest = 0;
  let longestStart = null;
  let longestEnd = null;
  let run = 0;
  let runStart = null;

  for (const day of sorted) {
    if (day.contributionCount > 0) {
      if (run === 0) runStart = day.date;
      run += 1;
      if (run > longest) {
        longest = run;
        longestStart = runStart;
        longestEnd = day.date;
      }
    } else {
      run = 0;
      runStart = null;
    }
  }

  let current = 0;
  let currentStart = null;
  let currentEnd = null;
  if (sorted.length > 0) {
    let idx = sorted.length - 1;
    // Allow today to be 0 if yesterday had contributions.
    if (sorted[idx].contributionCount === 0 && idx > 0 && sorted[idx - 1].contributionCount > 0) {
      idx -= 1;
    }
    if (sorted[idx].contributionCount > 0) {
      currentEnd = sorted[idx].date;
      while (idx >= 0 && sorted[idx].contributionCount > 0) {
        currentStart = sorted[idx].date;
        current += 1;
        idx -= 1;
      }
    }
  }

  return {
    current: { count: current, start: currentStart, end: currentEnd },
    longest: { count: longest, start: longestStart, end: longestEnd }
  };
}

function validateData(data) {
  if (!data || typeof data !== 'object') return false;
  if (typeof data.login !== 'string' || data.login.length === 0) return false;
  if (typeof data.fetchedAt !== 'string' || Number.isNaN(Date.parse(data.fetchedAt))) return false;
  if (!data.stats || typeof data.stats.totalContributions !== 'number') return false;
  if (!Array.isArray(data.languages)) return false;
  if (!data.calendar || !Array.isArray(data.calendar.weeks) || data.calendar.weeks.length === 0) return false;
  if (!data.streaks || typeof data.streaks.longest?.count !== 'number') return false;
  return true;
}

async function fetchAllRepositories(token, login) {
  const repos = [];
  let after = null;
  let hasNextPage = true;
  let guard = 0;

  while (hasNextPage && guard < 20) {
    guard += 1;
    const data = await graphqlRequest(token, REPOS_PAGE_QUERY, { login, after });
    const connection = data.user?.repositories;
    if (!connection) {
      throw new Error(`Could not read repositories for user "${login}".`);
    }
    for (const node of connection.nodes || []) {
      if (node) repos.push(node);
    }
    hasNextPage = Boolean(connection.pageInfo?.hasNextPage);
    after = connection.pageInfo?.endCursor || null;
    if (!after) break;
  }

  return repos;
}

function aggregateLanguages(repos) {
  const sizeMap = new Map();
  let totalBytes = 0;

  for (const repo of repos) {
    const edges = repo.languages?.edges || [];
    for (const edge of edges) {
      const name = edge?.node?.name;
      const size = Number(edge?.size) || 0;
      if (!name || size <= 0) continue;
      const existing = sizeMap.get(name) || { name, size: 0, color: edge.node.color || '#B9F12F' };
      existing.size += size;
      sizeMap.set(name, existing);
      totalBytes += size;
    }
  }

  return [...sizeMap.values()]
    .sort((a, b) => b.size - a.size)
    .map((entry) => ({
      name: entry.name,
      size: entry.size,
      percent: totalBytes > 0 ? Number(((entry.size / totalBytes) * 100).toFixed(2)) : 0,
      color: entry.color
    }));
}

async function main() {
  const config = await loadConfig();
  const token = process.env.GITHUB_TOKEN?.trim();
  const login = config.username;

  if (!token) {
    console.log(
      '[fetch] GITHUB_TOKEN is not set. Skipping live GitHub fetch without writing fake statistics.'
    );
    const existing = await readExistingCache();
    if (existing) {
      console.log(`[fetch] Preserving existing cached data from ${existing.fetchedAt}.`);
    }
    return;
  }

  try {
    console.log(`[fetch] Fetching GitHub GraphQL data for @${login}...`);
    const summaryData = await graphqlRequest(token, USER_SUMMARY_QUERY, { login });
    const user = summaryData.user;
    if (!user) {
      throw new Error(`GitHub user "${login}" was not found.`);
    }

    const repos = await fetchAllRepositories(token, login);
    const totalStars = repos.reduce((sum, repo) => sum + (Number(repo.stargazerCount) || 0), 0);
    const languages = aggregateLanguages(repos);

    const weeks = user.contributionsCollection?.contributionCalendar?.weeks || [];
    const days = weeks.flatMap((week) => week.contributionDays || []);
    const streaks = computeStreaks(days);

    const payload = {
      source: 'github-graphql',
      isSample: false,
      login: user.login,
      fetchedAt: new Date().toISOString(),
      stats: {
        totalContributions: Number(user.contributionsCollection?.contributionCalendar?.totalContributions) || 0,
        commits: Number(user.contributionsCollection?.totalCommitContributions) || 0,
        restrictedContributions: Number(user.contributionsCollection?.restrictedContributionsCount) || 0,
        pullRequests: Number(user.pullRequests?.totalCount) || 0,
        issues: Number(user.issues?.totalCount) || 0,
        stars: totalStars,
        repositories: Number(user.repositories?.totalCount) || repos.length,
        followers: Number(user.followers?.totalCount) || 0
      },
      streaks,
      languages,
      calendar: {
        totalContributions: Number(user.contributionsCollection?.contributionCalendar?.totalContributions) || 0,
        rangeStart: days.length > 0 ? days[0].date : null,
        rangeEnd: days.length > 0 ? days[days.length - 1].date : null,
        weeks
      }
    };

    if (!validateData(payload)) {
      throw new Error('Fetched GitHub payload failed validation.');
    }

    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmpPath = `${OUTPUT_PATH}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    await fs.rename(tmpPath, OUTPUT_PATH);

    console.log(
      `[fetch] Saved verified data to ${path.relative(ROOT_DIR, OUTPUT_PATH)} ` +
      `(${payload.stats.repositories} repos, ${payload.stats.totalContributions} contributions, ${languages.length} languages).`
    );
  } catch (err) {
    console.error(`[fetch] Update failed: ${err.message}`);
    const existing = await readExistingCache();
    if (existing) {
      console.error(`[fetch] Preserved last successful fetch from ${existing.fetchedAt}.`);
    } else {
      console.error('[fetch] No previous cached data exists. Output file was not created.');
    }
    process.exitCode = process.env.STRICT_FETCH === '1' ? 1 : 0;
  }
}

export { computeStreaks, validateData, aggregateLanguages };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}

/**
 * semantic-release 配置：main 线上唯一发版入口。
 *
 * 触发链：push/rollback -> CI 绿灯 -> release.yml（workflow_run）-> semantic-release。
 * 版本规则：feat -> minor；fix / perf / revert / security -> patch；breaking -> major。
 * 版本同步与提交由 @semantic-release/exec + @semantic-release/git 完成，保证
 * package.json、package-lock、ui 与根 CHANGELOG/README 单一事实来源一致。
 */
const repositoryUrl = process.env.GITHUB_REPOSITORY
  ? `https://github.com/${process.env.GITHUB_REPOSITORY}.git`
  : 'https://github.com/Libai-88/maharness.git';

const changelogTypes = [
  { type: 'feat', section: 'Added' },
  { type: 'fix', section: 'Fixed' },
  { type: 'perf', section: 'Performance' },
  { type: 'revert', section: 'Reverted' },
  { type: 'security', section: 'Security' },
  { type: 'refactor', section: 'Changed', hidden: true },
  { type: 'docs', section: 'Documentation', hidden: true },
  { type: 'chore', section: 'Miscellaneous Chores', hidden: true },
  { type: 'ci', section: 'Continuous Integration', hidden: true },
  { type: 'test', section: 'Tests', hidden: true },
  { type: 'build', section: 'Build System', hidden: true },
  { type: 'style', section: 'Styles', hidden: true },
];

export default {
  branches: ['maharness'],
  repositoryUrl,
  tagFormat: 'v${version}',
  plugins: [
    [
      '@semantic-release/commit-analyzer',
      {
        preset: 'conventionalcommits',
        releaseRules: [
          { type: 'feat', release: 'minor' },
          { type: 'fix', release: 'patch' },
          { type: 'perf', release: 'patch' },
          { type: 'revert', release: 'patch' },
          { type: 'security', release: 'patch' },
        ],
      },
    ],
    [
      '@semantic-release/release-notes-generator',
      {
        preset: 'conventionalcommits',
        presetConfig: { types: changelogTypes },
      },
    ],
    [
      '@semantic-release/changelog',
      {
        changelogFile: 'CHANGELOG.md',
        changelogTitle: '# 更新日志',
      },
    ],
    [
      '@semantic-release/exec',
      {
        prepareCmd: 'node .release/sync-version.mjs ${nextRelease.version}',
      },
    ],
    [
      '@semantic-release/git',
      {
        assets: [
          'CHANGELOG.md',
          'README.md',
          'web-agent/package.json',
          'web-agent/package-lock.json',
          'web-agent/ui/package.json',
          'web-agent/ui/package-lock.json',
          'desktop/package.json',
          'desktop/package-lock.json',
          'desktop/src-tauri/tauri.conf.json',
          'desktop/src-tauri/Cargo.toml',
          'desktop/src-tauri/Cargo.lock',
        ],
        message: 'chore(release): ${nextRelease.version} [skip ci]\n\n${nextRelease.notes}',
      },
    ],
    [
      '@semantic-release/github',
      {
        successComment: false,
        failComment: false,
        releasedLabels: false,
      },
    ],
  ],
};
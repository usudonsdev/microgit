/**
 * Git のコマンドでの記録（microCommit.ts の recordPathsViaGitCli・recordMicroCommitViaGitCli）の単体テスト。VS Code は使わない。
 * 観点：shadow に写った .gitignore に当たるファイルも記録する（失敗して index だけ進むと、過去へ戻ったときに中身が失われる）。
 * パターンの文字（[ ] *）を含む名前で、ほかのファイルを巻き込まない。
 */
import { strict as assert } from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'node:test';
import { GitRunner, recordMicroCommitViaGitCli, recordPathsViaGitCli } from '../../microCommit';

const run: GitRunner['run'] = (cwd, args, o) => execFileSync('git', args, { cwd, encoding: 'utf8', env: o?.env, stdio: ['ignore', 'pipe', 'pipe'] });
const git: GitRunner = { run, tryRun: (cwd, args) => { try { return run(cwd, args); } catch { return undefined; } } };
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };

for (const kind of ['まとめて記録', '保存 1 回の記録'] as const) {
    describe(`Git のコマンドでの記録：${kind}`, () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-rec-'));
        const save = (rel: string, text: string) => {
            fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
            fs.writeFileSync(path.join(dir, rel), text);
            const common = { shadowRepoPath: dir, currentTag: 'mb-1', message: () => `save ${rel}`, commitEnv: env };
            return kind === 'まとめて記録' ? recordPathsViaGitCli(git, { ...common, relativeFilePaths: [rel] }) : recordMicroCommitViaGitCli(git, { ...common, relativeFilePath: rel });
        };
        it('無視の対象のファイルと、パターンの文字を含む名前', () => {
            try {
                run(dir, ['init', '-q']);
                assert.equal(save('.gitignore', 'dist/\n').kind, 'created');
                assert.equal(save('dist/app.js', 'v1').kind, 'created');
                assert.equal(save('dist/app.js', 'v2').kind, 'created');
                assert.equal(run(dir, ['show', 'HEAD:dist/app.js']), 'v2');
                save('r1.txt', 'one');
                fs.writeFileSync(path.join(dir, 'r1.txt'), '記録していない中身');
                assert.equal(save('r[1].txt', 'x').kind, 'created');
                assert.equal(run(dir, ['show', 'HEAD:r1.txt']), 'one', 'ほかのファイルを巻き込んだ');
            } finally { fs.rmSync(dir, { recursive: true, force: true }); }
        });
    });
}

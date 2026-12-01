import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {startHarness,tempDir,until} from './helpers.ts';
import {GitWorkspace} from '../src/git-workspace.ts';
import {MAX_TEXT_FILE} from '../src/files.ts';
import type {GitDiffResponse} from '../../shared/protocol.ts';
// Explicitly requested Git integration; every Git process is confined to this disposable root.
function fixture(t:any){
 const root=tempDir(t,'ad-git-test-'),repo=path.join(root,'repo with spaces');mkdirSync(repo);
 const git=(folder:string,...args:string[])=>{
  assert.ok(folder.startsWith(root+path.sep),'never run Git in the task checkout');
  const env={...process.env,HOME:root,XDG_CONFIG_HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'};
  for(const name of Object.keys(env))if(/^GIT_/i.test(name)&&!['GIT_CONFIG_NOSYSTEM','GIT_TERMINAL_PROMPT'].includes(name))delete env[name as keyof typeof env];
  return execFileSync('git',['-c','core.hooksPath=/dev/null','-C',folder,...args],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 };
 git(repo,'init','-b','main');mkdirSync(path.join(repo,'subfolder'));writeFileSync(path.join(repo,'subfolder','demo.txt'),'original\n');git(repo,'add','.');git(repo,'-c','user.name=Test','-c','user.email=test@localhost','commit','-m','initial');
 return {root,repo,git};
}
test('Git API: main, new branch, existing branch and worktree with spaces preserve original changes',async t=>{
 const f=fixture(t),h=await startHarness(t);const p=await h.project(path.join(f.repo,'subfolder'));
 const endpoint=`/api/projects/${p.id}/git`;
 let state=await h.api('GET',`${endpoint}/workspace`);assert.equal(state.branch,'main');assert.equal(state.root,f.repo);assert.equal(state.worktrees[0].branch,'main');
 state=await h.api('POST',`${endpoint}/branch`,{branch:'feature/æøå',create:true});assert.equal(state.branch,'feature/æøå');
 state=await h.api('POST',`${endpoint}/branch`,{branch:'main'});assert.equal(state.branch,'main');
 writeFileSync(path.join(p.path,'demo.txt'),'local change\n');
 await assert.rejects(()=>h.api('POST',`${endpoint}/branch`,{branch:'feature/æøå'}),/409/);
 const result=await h.api('POST',`${endpoint}/worktrees`,{branch:'feature/worktree'});
 assert.equal(result.project.permissionMode,'ask');assert.equal(readFileSync(path.join(result.project.path,'demo.txt'),'utf8'),'original\n');assert.equal(readFileSync(path.join(p.path,'demo.txt'),'utf8'),'local change\n');
 assert.equal(f.git(f.repo,'branch','--show-current'),'main');assert.equal(f.git(result.worktreePath,'branch','--show-current'),'feature/worktree');assert.ok(result.project.path.endsWith('/subfolder'));
 await assert.rejects(()=>h.api('POST',`${endpoint}/branch`,{branch:'feature/worktree'}),/409/);
 const existing=await h.api('POST',`${endpoint}/worktrees`,{branch:'feature/æøå',existing:true,path:path.join(f.root,'existing branch')});
 assert.equal(f.git(existing.worktreePath,'branch','--show-current'),'feature/æøå');
 const open=await h.api('POST',`${endpoint}/worktrees/open`,{path:result.worktreePath});assert.ok(open.path===result.worktreePath);
 await assert.rejects(()=>h.api('POST',`${endpoint}/worktrees/open`,{path:f.root}),/400/);
});
test('Git validates refs, existing directories and initial commit; no implicit stash or overwrite',async t=>{
 const f=fixture(t),h=await startHarness(t),p=await h.project(f.repo),url=`/api/projects/${p.id}/git`;
 for(const branch of ['--force','@{-1}','bad..ref','a.lock','x\nmain'])await assert.rejects(()=>h.api('POST',`${url}/branch`,{branch,create:true}),/400/);
 await assert.rejects(()=>h.api('POST',`${url}/branch`,{branch:'okay',create:true,base:'missing'}),/400/);
 await assert.rejects(()=>h.api('POST',`${url}/worktrees`,{branch:'new',path:f.repo}),/409/);
 const empty=await h.project();assert.equal((await h.api('GET',`/api/projects/${empty.id}/git/workspace`)).repository,false);
 await assert.rejects(()=>h.api('POST',`/api/projects/${empty.id}/git/branch`,{branch:'feature',create:true}),/409/);
 assert.equal(f.git(f.repo,'status','--porcelain'),'');assert.equal(f.git(f.repo,'branch','--show-current'),'main');
});

test("Working diff includes tracked and untracked net changes, with bounded text reads", async (t) => {
 const { root, repo, git } = fixture(t);
 const folder = path.join(repo, "subfolder");
 const write = (name: string, text: string | Buffer) => writeFileSync(path.join(folder, name), text);
 for (const name of ["staged.txt", "deleted.txt", "old name.txt", "outside.txt"]) write(name, name + "\n");
 git(repo, "add", ".");
 git(repo, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "tracked fixtures");
 write("demo.txt", "original\nworktree\n");
 write("staged.txt", "staged\n");
 git(repo, "add", "subfolder/staged.txt");
 write("staged.txt", "staged and then edited\n");
 unlinkSync(path.join(folder, "deleted.txt"));
 git(repo, "mv", "subfolder/old name.txt", "subfolder/new name.txt");
 const unusualName = "untracked\tname\næ.txt";
 write(unusualName, "untracked\n");
 write("bin.dat", Buffer.from([0x61, 0, 0x62]));
 write("invalid.dat", Buffer.from([0x61, 0xc3]));
 write("large.txt", Buffer.alloc(MAX_TEXT_FILE + 1, 0x61));
 const outside = path.join(root, "outside.txt");
 writeFileSync(outside, "outside the project\n");
 unlinkSync(path.join(folder, "outside.txt"));
 symlinkSync(outside, path.join(folder, "outside.txt"));
 writeFileSync(path.join(repo, "other-project.txt"), "outside the selected subfolder\n");

 const h = await startHarness(t), project = await h.project(folder);
 const url = `/api/projects/${project.id}/git/diff?scope=working`;
 const result: GitDiffResponse = await h.api("GET", url);
 assert.equal(result.isGitRepo, true);
 assert.equal(result.headRef, "HEAD");
 const files = Object.fromEntries(result.files.map((file) => [file.path, file]));
 assert.deepEqual(Object.keys(files).sort(), ["demo.txt", "staged.txt", "deleted.txt", "new name.txt", unusualName, "bin.dat", "invalid.dat", "large.txt", "outside.txt"].sort());
 assert.deepEqual(files["demo.txt"], { path: "demo.txt", before: "original\n", after: "original\nworktree\n", status: "modified", added: 1, removed: 0 });
 assert.deepEqual(files["staged.txt"], { path: "staged.txt", before: "staged.txt\n", after: "staged and then edited\n", status: "modified", added: 1, removed: 1 });
 assert.equal(files[unusualName].status, "added");
 assert.equal(files[unusualName].after, "untracked\n");
 assert.equal(files["deleted.txt"].status, "deleted");
 assert.equal(files["deleted.txt"].after, null);
 assert.equal(files["new name.txt"].status, "renamed");
 assert.equal(files["new name.txt"].oldPath, "old name.txt");
 assert.equal(files["new name.txt"].before, "old name.txt\n");
 for (const name of ["bin.dat", "invalid.dat", "outside.txt"]) {
  assert.equal(files[name].binary, true);
  assert.equal(files[name].after, null);
 }
 assert.equal(files["large.txt"].tooLarge, true);
 assert.equal(files["large.txt"].after, null);
 assert.equal(git(repo, "show", ":subfolder/staged.txt"), "staged");
 for (let i = 0; i < 65; i++) write(`extra-${i}.txt`, "extra\n");
 const capped: GitDiffResponse = await h.api("GET", url);
 assert.equal(capped.truncated, true);
 assert.equal(capped.files.length, 60);
});

test("Branch diff uses the merge base, respects the selected base and validates the query", async (t) => {
 const { root, repo, git } = fixture(t);
 const write = (name: string, text: string | Buffer) => writeFileSync(path.join(repo, name), text);
 const commit = (message: string) => {
  git(repo, "add", ".");
  git(repo, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", message);
 };
 git(repo, "switch", "-c", "feature");
 write("subfolder/demo.txt", "feature\n");
 write("large-committed.txt", Buffer.alloc(MAX_TEXT_FILE + 1, 0x62));
 write("binary-committed.dat", Buffer.from([0, 0x61]));
 commit("feature commit");
 git(repo, "switch", "main");
 write("subfolder/demo.txt", "base advanced\n");
 write("base-only.txt", "new on main\n");
 commit("base advances");
 git(repo, "update-ref", "refs/remotes/origin/trunk", "main");
 git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
 git(repo, "switch", "feature");
 write("subfolder/demo.txt", "local only\n");

 const h = await startHarness(t), project = await h.project(repo);
 const endpoint = `/api/projects/${project.id}/git/diff`;
 const result: GitDiffResponse = await h.api("GET", `${endpoint}?scope=branch`);
 assert.equal(result.baseRef, "origin/trunk");
 assert.equal(result.files.some((file) => file.path === "base-only.txt"), false);
 const files = Object.fromEntries(result.files.map((file) => [file.path, file]));
 assert.deepEqual(files["subfolder/demo.txt"], { path: "subfolder/demo.txt", before: "original\n", after: "feature\n", status: "modified", added: 1, removed: 1 });
 assert.equal(files["large-committed.txt"].tooLarge, true);
 assert.equal(files["large-committed.txt"].after, null);
 assert.equal(files["binary-committed.dat"].binary, true);
 assert.deepEqual((await h.api("GET", `${endpoint}?scope=branch&base=feature`)).files, []);
 for (const query of ["", "?scope=turn", "?scope=branch&base=--help", "?scope=branch&base=main..HEAD", "?scope=branch&base=main%5E"]) {
  await assert.rejects(() => h.api("GET", endpoint + query), /400/);
 }
 const plain = await h.project();
 assert.deepEqual(await h.api("GET", `/api/projects/${plain.id}/git/diff?scope=working`), { scope: "working", files: [], isGitRepo: false });
 const unborn = path.join(root, "unborn");
 mkdirSync(unborn);
 git(unborn, "init", "-b", "main", "--object-format=sha256");
 writeFileSync(path.join(unborn, "staged.txt"), "initial\n");
 git(unborn, "add", ".");
 const newProject = await h.project(unborn);
 const initial: GitDiffResponse = await h.api("GET", `/api/projects/${newProject.id}/git/diff?scope=working`);
 assert.equal(initial.isGitRepo, true);
 assert.deepEqual(initial.files, [{ path: "staged.txt", before: null, after: "initial\n", status: "added", added: 1, removed: 0 }]);
});
test('Git worktrees share the model-work guard and concurrent mutations are rejected',async t=>{
 const f=fixture(t),h=await startHarness(t),p=await h.project(f.repo),active:any[]=[];
 const git=new GitWorkspace({dataDir:h.app.config.dataDir,env:()=>Object.fromEntries(Object.entries(process.env).filter((e):e is [string,string]=>typeof e[1]==='string')),activeProjects:()=>active});t.after(()=>git.close());
 const tree=await git.createWorktree(p,{branch:'parallel',path:path.join(f.root,'parallel')});const other=await h.project(tree.path);active.push(other);
 await assert.rejects(()=>git.switchBranch(p,{branch:'blocked',create:true}),/modell jobber/);active.length=0;
 const first=git.switchBranch(p,{branch:'allowed',create:true});await assert.rejects(()=>git.switchBranch(p,{branch:'racing',create:true}),/Git-handling pågår/);await first;
 assert.equal(f.git(f.repo,'branch','--show-current'),'allowed');
 const thread=await h.thread(other.id);await h.api('POST',`/api/threads/${thread.id}/messages`,{text:'',shell:'sleep 30'});await until(()=>h.app.store.thread(thread.id)!.running,'real run waiting for approval');
 await assert.rejects(()=>h.api('POST',`/api/projects/${p.id}/git/branch`,{branch:'blocked-by-related-run',create:true}),/409/);
 await h.api('POST',`/api/threads/${thread.id}/stop`);
});
test('Version history contains all bundled entries without latest-three truncation',async t=>{
 const h=await startHarness(t),all=await h.api('GET','/api/releases'),latest=await h.api('GET','/api/whatsnew');
 assert.ok(all.entries.length>latest.entries.length);assert.ok(all.entries.length>15);assert.ok(all.entries.every((e:any)=>e.body.trim().length>0));assert.equal(all.entries[0].title,latest.entries[0].title);
 assert.ok(all.entries.some((e:any)=>e.title.startsWith('0.5')));
 // Structured for the window: version, name, date and build, and the body as plain blocks.
 const first=all.entries[0],last=all.entries.at(-1);
 assert.match(first.version,/^\d+\.\d+\.\d+$/);assert.ok(first.name&&!first.name.includes('('));assert.match(first.date,/\d{4}$/);
 assert.ok(first.blocks.length>0&&first.blocks.every((b:any)=>['heading','item','text'].includes(b.kind)&&typeof b.text==='string'));
 assert.equal(last.version,null);assert.match(last.name,/^Runde 1/);
});

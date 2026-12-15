const js = new Bun.Transpiler({loader:'ts',target:'node'}).transformSync(await Bun.file('qa/endurance.ts').text());
const run = Bun.spawn(['node', '--expose-gc', '--input-type=commonjs'], {
  stdin: new Blob([js]), stdout: 'inherit', stderr: 'inherit',
});
process.exit(await run.exited);

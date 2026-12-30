import { cli } from "../../src/testing/cli.ts";
import { tempProject, type TempProject } from "../../src/testing/project.ts";

/** Serial JSON commands with project-relative inputs. Only the command needs the project cwd. */
export function sourceProject(): TempProject {
  const project = tempProject();
  project.cli = async (args, options) => {
    const cwd = process.cwd();
    try {
      process.chdir(project.dir);
      const result = await cli(args, options);
      return { ...result, json: JSON.parse(result.stdout) };
    } finally {
      process.chdir(cwd);
    }
  };
  return project;
}

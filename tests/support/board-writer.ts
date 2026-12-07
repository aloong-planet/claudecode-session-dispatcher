// A process of its own that creates tasks on a board, as another dispatcher or worker session's server would. Arguments:
// the board's file, the pool directory and how many tasks to create. It prints the numbers it was given and the refusals it got, as JSON.
import { TaskBoard } from "../../src/board.ts";

const [path, directory, count] = process.argv.slice(2) as [string, string, string];
const board = new TaskBoard(path, directory);
const numbers: number[] = [];
const refused: string[] = [];
for (let i = 0; i < Number(count); i++) {
  try {
    numbers.push(Number(/#(\d+)/.exec(board.create({ title: `task ${process.pid}-${i}` }))![1]));
  } catch (error) {
    refused.push((error as Error).message);
  }
}
console.log(JSON.stringify({ numbers, refused }));

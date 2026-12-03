import { expect, it } from "vite-plus/test";

import { blurtPromptCommand } from "./blurtPromptCommand";

it.each([
  ["Go ahead and write the next prompt.", "write"],
  ["write me the next prompt", "write"],
  ["Okay, can you draft my next message please?", "write"],
  ["Send the next prompt", "send"],
  ["go ahead and send the suggested prompt.", "send"],
  ["What is this project?", null],
  ["Write the next prompt template for the onboarding flow", null],
  ["Don't send the next prompt", null],
  ["Write a test for the parser", null],
])("reads %j as %s", (said, command) => {
  expect(blurtPromptCommand(said)).toBe(command);
});

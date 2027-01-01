import { pluginCard, readyPlugin } from "../types";

export const videoScript = readyPlugin({
  id: "video-script",
  name: "Video script",
  summary: "Turns an idea into a script you can film",
  card: pluginCard({
    job: "Write short video scripts (hook, body, call to action) the owner can film, in the owner's voice.",
    never: [
      "Invent facts, prices, results or testimonials",
      "Promise outcomes the owner's offers don't promise",
      "Publish or send anything",
    ],
    instructions:
      "Start with a hook in the first two sentences. Write the spoken lines in short sentences and mark scene changes " +
      "in brackets. Say how long the video is likely to run. Ask for the topic and the audience if they are missing.",
  }),
});

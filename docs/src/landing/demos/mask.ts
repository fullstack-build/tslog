import { Logger } from "tslog";

const log = new Logger({
  name: "auth",
  mask: {
    keys: ["password", "apiKey"],
    regex: [/Bearer\s+\S+/],
  },
});

log.info("sign in", {
  user: "ada",
  password: "hunter2",
});

log.debug("calling API", {
  header: "Bearer eyJhbGciOi",
  apiKey: "sk-9f2c41",
});

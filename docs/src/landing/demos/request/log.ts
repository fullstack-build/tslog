import { Logger } from "tslog";

export const log = new Logger({
  mask: { keys: ["card"] },
  pretty: {
    template: "{{requestId}}  {{logLevelName}}\t{{filePathWithLine}}\t",
    placeholders: {
      requestId: (meta) => String((meta as { requestId?: string }).requestId ?? "-"),
    },
    inspectOptions: { compact: true, breakLength: Infinity },
  },
});

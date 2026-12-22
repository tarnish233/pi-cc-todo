import { Rpc } from "@opencode/plugin/rpc";

export const pluginID = "opencode-todo";

const session = {
  type: "object",
  properties: { sessionID: { type: "string", minLength: 1 } },
  required: ["sessionID"],
  additionalProperties: false,
} as const;

export const TodoRpc = Rpc.define({
  id: pluginID,
  methods: {
    get: {
      input: session,
      output: {
        type: "object",
        properties: {
          tasks: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "integer" },
                subject: { type: "string" },
                status: { enum: ["pending", "in_progress", "completed"] },
                activeForm: { type: "string" },
                blockedBy: { type: "array", items: { type: "integer" } },
              },
              required: ["id", "subject", "status"],
              additionalProperties: false,
            },
          },
        },
        required: ["tasks"],
        additionalProperties: false,
      },
    },
  },
  events: { updated: { schema: session } },
});

export type VisibleTask = {
  id: number;
  subject: string;
  status: "pending" | "in_progress" | "completed";
  activeForm?: string;
  blockedBy?: number[];
};

import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { addMicroTask, checkMicroWrite } from "@/lib/plan";

type Ctx = { params: Promise<{ id: string }> };

const body = z.object({
  title: z.string().trim().min(1, "Type a name.").max(500),
  assigneeId: z.string().min(1).optional(),
  plannedHours: z.number().min(0).max(999).nullable().optional(),
});

// A new project task, typed under a micro achievement on the Timeline.
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkMicroWrite(me, id); // refused before the body is read (APL-2651)
  return Response.json({ task: await addMicroTask(me, id, await parseBody(req, body)) }, { status: 201 });
});

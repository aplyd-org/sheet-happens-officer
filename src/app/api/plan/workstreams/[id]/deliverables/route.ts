import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { addDeliverable, checkRecordWrite } from "@/lib/plan";
import { deliverableCreate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkRecordWrite(me, "workstream", id);
  return Response.json({ deliverable: await addDeliverable(me, id, await parseBody(req, deliverableCreate)) }, { status: 201 });
});

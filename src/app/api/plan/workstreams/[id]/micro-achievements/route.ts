import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { addMicro, checkRecordWrite } from "@/lib/plan";
import { microCreate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkRecordWrite(me, "workstream", id);
  return Response.json({ microAchievement: await addMicro(me, id, await parseBody(req, microCreate)) }, { status: 201 });
});

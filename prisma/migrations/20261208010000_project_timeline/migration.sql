-- Timeline tab: the micro achievement tracker's project plan (phases and workstreams, deliverables, micro achievements
-- with their weekly promises). Tasks may sit under a micro achievement and carry hours planned / taken.
-- Additive only: no existing column or row is changed.

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "planVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "actualHours" DOUBLE PRECISION,
ADD COLUMN     "microAchievementId" TEXT,
ADD COLUMN     "planPosition" DOUBLE PRECISION,
ADD COLUMN     "plannedHours" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "PlanItem" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startWeek" DATE,
    "endWeek" DATE,
    "plannedStart" DATE,
    "plannedEnd" DATE,
    "drawnOn" DATE,
    "color" TEXT,
    "parentId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanDeliverable" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workstreamId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "ownerId" TEXT,
    "status" TEXT NOT NULL,
    "weight" INTEGER NOT NULL DEFAULT 1,
    "startDate" DATE NOT NULL,
    "dueDate" DATE NOT NULL,
    "agreedDate" DATE,
    "deliveredOn" DATE,
    "drawnOn" DATE,
    "links" JSONB NOT NULL DEFAULT '[]',
    "values" JSONB,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanDeliverable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MicroAchievement" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workstreamId" TEXT NOT NULL,
    "deliverableId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "doneMeans" TEXT NOT NULL DEFAULT '',
    "ownerId" TEXT NOT NULL,
    "weight" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL,
    "targetWeek" DATE NOT NULL,
    "commitments" JSONB NOT NULL DEFAULT '[]',
    "achievedWeek" DATE,
    "order" INTEGER,
    "addedOn" DATE,
    "proofUrl" TEXT,
    "reopened" JSONB,
    "values" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MicroAchievement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlanItem_projectId_position_idx" ON "PlanItem"("projectId", "position");

-- CreateIndex
CREATE INDEX "PlanDeliverable_projectId_idx" ON "PlanDeliverable"("projectId");

-- CreateIndex
CREATE INDEX "PlanDeliverable_workstreamId_idx" ON "PlanDeliverable"("workstreamId");

-- CreateIndex
CREATE INDEX "MicroAchievement_projectId_idx" ON "MicroAchievement"("projectId");

-- CreateIndex
CREATE INDEX "MicroAchievement_workstreamId_idx" ON "MicroAchievement"("workstreamId");

-- CreateIndex
CREATE INDEX "MicroAchievement_deliverableId_idx" ON "MicroAchievement"("deliverableId");

-- CreateIndex
CREATE INDEX "MicroAchievement_ownerId_idx" ON "MicroAchievement"("ownerId");

-- CreateIndex
CREATE INDEX "Task_microAchievementId_idx" ON "Task"("microAchievementId");

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_microAchievementId_fkey" FOREIGN KEY ("microAchievementId") REFERENCES "MicroAchievement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanItem" ADD CONSTRAINT "PlanItem_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanDeliverable" ADD CONSTRAINT "PlanDeliverable_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanDeliverable" ADD CONSTRAINT "PlanDeliverable_workstreamId_fkey" FOREIGN KEY ("workstreamId") REFERENCES "PlanItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MicroAchievement" ADD CONSTRAINT "MicroAchievement_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MicroAchievement" ADD CONSTRAINT "MicroAchievement_workstreamId_fkey" FOREIGN KEY ("workstreamId") REFERENCES "PlanItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MicroAchievement" ADD CONSTRAINT "MicroAchievement_deliverableId_fkey" FOREIGN KEY ("deliverableId") REFERENCES "PlanDeliverable"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MicroAchievement" ADD CONSTRAINT "MicroAchievement_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Timeline tab (project plan): phases, workstreams, deliverables, micro achievements; tasks may link to a micro achievement
-- and carry planned / actual hours. Additive only: no existing column or row is changed.

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "actualHours" DOUBLE PRECISION,
ADD COLUMN     "microAchievementId" TEXT,
ADD COLUMN     "plannedHours" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "PlanPhase" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "PlanPhase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanWorkstream" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "phaseId" TEXT,
    "name" TEXT NOT NULL,
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "PlanWorkstream_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanDeliverable" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workstreamId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "deliveredAt" TIMESTAMP(3),
    "proofUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "PlanDeliverable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MicroAchievement" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workstreamId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "weekStart" TIMESTAMP(3) NOT NULL,
    "plannedWeekStart" TIMESTAMP(3) NOT NULL,
    "ownerId" TEXT,
    "completedAt" TIMESTAMP(3),
    "position" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "MicroAchievement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlanPhase_projectId_position_idx" ON "PlanPhase"("projectId", "position");

-- CreateIndex
CREATE INDEX "PlanWorkstream_projectId_position_idx" ON "PlanWorkstream"("projectId", "position");

-- CreateIndex
CREATE INDEX "PlanDeliverable_projectId_idx" ON "PlanDeliverable"("projectId");

-- CreateIndex
CREATE INDEX "PlanDeliverable_workstreamId_idx" ON "PlanDeliverable"("workstreamId");

-- CreateIndex
CREATE INDEX "MicroAchievement_projectId_weekStart_idx" ON "MicroAchievement"("projectId", "weekStart");

-- CreateIndex
CREATE INDEX "MicroAchievement_workstreamId_idx" ON "MicroAchievement"("workstreamId");

-- CreateIndex
CREATE INDEX "MicroAchievement_ownerId_idx" ON "MicroAchievement"("ownerId");

-- CreateIndex
CREATE INDEX "Task_microAchievementId_idx" ON "Task"("microAchievementId");

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_microAchievementId_fkey" FOREIGN KEY ("microAchievementId") REFERENCES "MicroAchievement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanPhase" ADD CONSTRAINT "PlanPhase_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanWorkstream" ADD CONSTRAINT "PlanWorkstream_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanWorkstream" ADD CONSTRAINT "PlanWorkstream_phaseId_fkey" FOREIGN KEY ("phaseId") REFERENCES "PlanPhase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanDeliverable" ADD CONSTRAINT "PlanDeliverable_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanDeliverable" ADD CONSTRAINT "PlanDeliverable_workstreamId_fkey" FOREIGN KEY ("workstreamId") REFERENCES "PlanWorkstream"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MicroAchievement" ADD CONSTRAINT "MicroAchievement_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MicroAchievement" ADD CONSTRAINT "MicroAchievement_workstreamId_fkey" FOREIGN KEY ("workstreamId") REFERENCES "PlanWorkstream"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MicroAchievement" ADD CONSTRAINT "MicroAchievement_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

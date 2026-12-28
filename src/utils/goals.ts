import type { LocalGoalsRecord } from '@/types/airtable'

// The year an annual goal belongs to: its deadline's year when it has one,
// otherwise the year it was created (older annual goals have no deadline).
export function getAnnualGoalYear(goal: Pick<LocalGoalsRecord, 'deadline' | 'createdTime'>): number {
  if (goal.deadline) return Number(goal.deadline.slice(0, 4))
  return new Date(goal.createdTime).getFullYear()
}

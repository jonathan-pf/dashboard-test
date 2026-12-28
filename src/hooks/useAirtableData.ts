import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLiveQuery } from 'dexie-react-hooks'
import { getAnnualGoalYear } from '@/utils/goals'
import { db, getCurrentWeek, getLastWeek, getNextWeek } from '@/db'
import { syncService } from '@/services/sync'
import type {
  LocalHealthRecord,
  LocalWordsRecord,
  LocalGoalsRecord,
  LocalIdeasRecord,
  LocalRulesRecord,
  LocalEventsRecord,
  LocalLeisureRecord,
  LocalThresholdsRecord,
  LocalHabitLogRecord,
  LocalMetricsRecord,
  LocalMetricConfigRecord,
  LocalPersonRecord,
  LocalContactLogRecord,
  LocalDonationRecord,
  EventTag,
} from '@/types/airtable'
import { DEFAULT_HABITS, BUILT_IN_TILE_NAMES } from '@/types/airtable'
import { latestContactByPerson, overdueRatio } from '@/utils/people'
import type { SugarThresholdPeriod } from '@/types/airtable'
import { getTrafficLightColor, type TrafficLightColor } from '@/config/trafficLights'
import { periodDailySeries, aggregateSeries } from '@/utils/sugar'

// Query keys
export const queryKeys = {
  health: ['health'] as const,
  words: ['words'] as const,
  weeks: ['weeks'] as const,
  goals: ['goals'] as const,
  areas: ['areas'] as const,
  ideas: ['ideas'] as const,
  career: ['career'] as const,
  donations: ['donations'] as const,
  rules: ['rules'] as const,
  events: ['events'] as const,
  leisure: ['leisure'] as const,
  thresholds: ['thresholds'] as const,
  habitLog: ['habitLog'] as const,
  metrics: ['metrics'] as const,
  metricConfig: ['metricConfig'] as const,
  people: ['people'] as const,
  contactLog: ['contactLog'] as const,
  currentWeek: ['weeks', 'current'] as const,
  healthByType: (type: string) => ['health', 'type', type] as const,
  wordsByWeek: (weekId: string) => ['words', 'week', weekId] as const,
}

// Use Dexie's live queries for reactive local data
export function useHealth() {
  return useLiveQuery(() => db.health.orderBy('date').reverse().toArray(), [])
}

export function useHealthByType(type: LocalHealthRecord['type']) {
  return useLiveQuery(
    () => db.health.where('type').equals(type).reverse().sortBy('date'),
    [type]
  )
}

export function useWords() {
  return useLiveQuery(() => db.words.orderBy('when').reverse().toArray(), [])
}

export function useWordsByWeek(weekId: string | null) {
  return useLiveQuery(
    () => (weekId ? db.words.where('weekId').equals(weekId).toArray() : []),
    [weekId]
  )
}

export function useWeeks() {
  return useLiveQuery(() => db.weeks.orderBy('weekCommencing').reverse().toArray(), [])
}

export function useCurrentWeek() {
  return useLiveQuery(() => getCurrentWeek(), [])
}

export function useLastWeek() {
  return useLiveQuery(() => getLastWeek(), [])
}

export function useNextWeek() {
  return useLiveQuery(() => getNextWeek(), [])
}

export function useGoals() {
  return useLiveQuery(() => db.goals.toArray(), [])
}

export function useAreas() {
  return useLiveQuery(() => db.areas.orderBy('name').toArray(), [])
}

export function useIdeas() {
  return useLiveQuery(() => db.ideas.orderBy('when').reverse().toArray(), [])
}

export function useIdeasByStatus(status: NonNullable<LocalIdeasRecord['status']>) {
  return useLiveQuery(
    () => db.ideas.where('status').equals(status).reverse().sortBy('when'),
    [status]
  )
}

export function useIdeasByType(type: LocalIdeasRecord['type']) {
  return useLiveQuery(
    () => db.ideas.where('type').equals(type).reverse().sortBy('when'),
    [type]
  )
}

export function useCareerTotals() {
  return useLiveQuery(
    () => db.career.toCollection().first(),
    []
  )
}

// All donations, newest year first
export function useDonations() {
  return useLiveQuery(() => db.donations.orderBy('year').reverse().toArray(), [])
}

export function useCreateDonation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalDonationRecord, 'id' | 'name' | 'createdTime'>) =>
      syncService.createDonationRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.donations })
      queryClient.invalidateQueries({ queryKey: queryKeys.career })
    },
  })
}

// All metric records, newest first
export function useMetrics() {
  return useLiveQuery(() => db.metrics.orderBy('createdTime').reverse().toArray(), [])
}

export function usePeople() {
  return useLiveQuery(() => db.people.orderBy('name').toArray(), [])
}

export function useContactLogs() {
  return useLiveQuery(() => db.contactLog.orderBy('date').reverse().toArray(), [])
}

// Distinct active people contacted in the last N days, optionally by category
export function usePeopleSeenLastDays(days: number, category: 'Work' | 'Social' | null = null) {
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() - days)
  const cutoffStr = cutoff.toISOString().split('T')[0]

  return useLiveQuery(
    async () => {
      const people = await db.people.filter(p => p.status === 'Active' && (!category || p.category === category)).toArray()
      const ids = new Set(people.map(p => p.id))
      const logs = await db.contactLog
        .filter(l => (l.type ?? 'Met') === 'Met' && l.date >= cutoffStr && l.personId !== null && ids.has(l.personId))
        .toArray()
      return new Set(logs.map(l => l.personId)).size
    },
    [cutoffStr, category]
  )
}

// Active people overdue relative to their warmth cadence (never-contacted counts)
export function usePeopleOverdueCount(category: 'Work' | 'Social' | null = null) {
  return useLiveQuery(
    async () => {
      const people = await db.people.filter(p => p.status === 'Active' && (!category || p.category === category)).toArray()
      const logs = await db.contactLog.filter(l => (l.type ?? 'Met') === 'Met').toArray()
      const latest = latestContactByPerson(logs)
      return people.filter(p => overdueRatio(p, latest.get(p.id)) >= 1).length
    },
    [category]
  )
}

// Per-metric display settings (home pin + order)
export function useMetricConfigs() {
  return useLiveQuery(() => db.metricConfig.toArray(), [])
}

// Built-in Totals tiles hidden via Metric Config (row present with Show on Home unchecked)
export function useHiddenBuiltInTiles() {
  return useLiveQuery(async () => {
    const configs = await db.metricConfig.toArray()
    return new Set(
      configs
        .filter((c) => !c.showOnHome && (BUILT_IN_TILE_NAMES as readonly string[]).includes(c.metric))
        .map((c) => c.metric)
    )
  }, [])
}

// Metrics pinned to the Home page, in configured order, each with its latest record
export function useHomeMetrics() {
  return useLiveQuery(async () => {
    const configs = await db.metricConfig.toArray()
    const pinned = configs
      // Built-in tile names use Metric Config for hide/show, not metric pinning
      .filter((c) => c.showOnHome && !(BUILT_IN_TILE_NAMES as readonly string[]).includes(c.metric))
      .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.metric.localeCompare(b.metric))

    const result: { metric: string; latest: LocalMetricsRecord | null }[] = []
    for (const config of pinned) {
      const records = await db.metrics.where('metric').equals(config.metric).toArray()
      const latest = records.length > 0
        ? records.reduce((max, m) => (m.createdTime > max.createdTime ? m : max), records[0])
        : null
      result.push({ metric: config.metric, latest })
    }
    return result
  }, [])
}

export function useRules() {
  return useLiveQuery(() => db.rules.toArray(), [])
}

export function useRulesByStatus(status: LocalRulesRecord['status']) {
  return useLiveQuery(
    () => db.rules.where('status').equals(status).toArray(),
    [status]
  )
}

export function useEvents() {
  return useLiveQuery(() => db.events.orderBy('date').reverse().toArray(), [])
}

export function useLeisure() {
  return useLiveQuery(() => db.leisure.orderBy('dateStarted').reverse().toArray(), [])
}

// Whole days between a YYYY-MM-DD date and today (0 = today)
function daysSince(dateStr: string): number {
  const today = new Date().toISOString().split('T')[0]
  const ms = new Date(today).getTime() - new Date(dateStr.slice(0, 10)).getTime()
  return Math.max(0, Math.round(ms / 86400000))
}

// All habit log entries, newest first
export function useHabitLogs() {
  return useLiveQuery(() => db.habitLog.orderBy('date').reverse().toArray(), [])
}

// Distinct habit names: everything ever logged, plus the starter defaults
export function useHabitNames() {
  return useLiveQuery(async () => {
    const logs = await db.habitLog.toArray()
    const names = new Set<string>(DEFAULT_HABITS)
    for (const log of logs) {
      if (log.habit) names.add(log.habit)
    }
    return [...names].sort((a, b) => a.localeCompare(b))
  }, [])
}

// Whole days since a habit was last logged (0 = today, null = never logged)
export function useHabitDaysSinceLast(habit: string) {
  return useLiveQuery(
    async () => {
      const logs = await db.habitLog.where('habit').equals(habit).toArray()
      if (logs.length === 0) return null
      const latest = logs.reduce((max, l) => (l.date > max ? l.date : max), logs[0].date)
      return daysSince(latest)
    },
    [habit]
  )
}

// Count of times a habit was logged in the last N days
export function useHabitCountLastDays(habit: string, days: number) {
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() - days)
  const cutoffStr = cutoff.toISOString().split('T')[0]

  return useLiveQuery(
    () => db.habitLog.where('habit').equals(habit).and((l) => l.date >= cutoffStr).count(),
    [habit, cutoffStr]
  )
}

// Leisure backlog: items still waiting to be started, optionally of one type,
// as both an item count and total queued seconds
export function usePlannedLeisureQueue(type: LocalLeisureRecord['type'] | null = null) {
  return useLiveQuery(
    async () => {
      const queued = await db.leisure
        .filter(item => item.status === 'Planned' && (!type || item.type === type))
        .toArray()
      return {
        count: queued.length,
        totalSeconds: queued.reduce((sum, item) => sum + (item.duration ?? 0), 0),
      }
    },
    [type]
  )
}

// Thresholds sorted by their explicit display order (unordered ones last, by name).
// The Dashboard traffic-light grid and the Thresholds page both use this.
export function useThresholds() {
  return useLiveQuery(async () => {
    const all = await db.thresholds.toArray()
    return all.sort(
      (a, b) =>
        (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name)
    )
  }, [])
}

// Sugar Summary (CGM) records within the last N days, sorted ascending by date
export function useSugarSummary(days = 30) {
  const start = new Date()
  start.setDate(start.getDate() - days)
  const startStr = start.toISOString().split('T')[0]
  return useLiveQuery(
    () => db.sugarSummary.where('date').aboveOrEqual(startStr).sortBy('date'),
    [startStr]
  )
}

// Aggregated glucose value for a bucket (or whole day), for a threshold definition
export function useSugarPeriodValue(
  period: SugarThresholdPeriod,
  aggregation: string,
  days: number | null
) {
  return useLiveQuery(
    async () => {
      const records = await db.sugarSummary.toArray()
      const series = periodDailySeries(records, period)
      return aggregateSeries(series, aggregation, days)
    },
    [period, aggregation, days]
  )
}

export function useAllThresholdColors() {
  return useLiveQuery(async () => {
    const thresholds = await db.thresholds.toArray()
    if (!thresholds || thresholds.length === 0) return new Map<string, TrafficLightColor>()

    const colors = new Map<string, TrafficLightColor>()

    for (const t of thresholds) {
      let value: number | null = null

      if (t.source === 'health' && t.healthType) {
        const getHealthInRange = async (days: number) => {
          const cutoff = new Date()
          cutoff.setDate(cutoff.getDate() - days)
          const cutoffStr = cutoff.toISOString().split('T')[0]
          return db.health.where('type').equals(t.healthType!).and(r => r.date >= cutoffStr).toArray()
        }

        if (t.aggregation === 'lastValue') {
          const records = await db.health.where('type').equals(t.healthType).toArray()
          const sorted = records.sort((a, b) => b.date.localeCompare(a.date))
          value = sorted[0]?.value ?? null
        } else if (t.aggregation === 'sumLast7Days') {
          const records = await getHealthInRange(7)
          value = records.reduce((sum, r) => sum + r.value, 0)
        } else if (t.aggregation === 'sumLastNDays') {
          const records = await getHealthInRange(t.days ?? 7)
          value = records.reduce((sum, r) => sum + r.value, 0)
        } else if (t.aggregation === 'averageLast3') {
          const records = await db.health.where('type').equals(t.healthType).toArray()
          const sorted = records.sort((a, b) => b.date.localeCompare(a.date))
          if (sorted.length > 0) {
            const slice = sorted.slice(0, 3)
            value = slice.reduce((sum, r) => sum + r.value, 0) / slice.length
          }
        } else if (t.aggregation === 'averageLastNDays') {
          const records = await getHealthInRange(t.days ?? 7)
          if (records.length > 0) {
            value = records.reduce((sum, r) => sum + r.value, 0) / records.length
          }
        }
      } else if (t.source === 'ideas' && t.ideaType) {
        const days = t.days ?? 7
        const boundary = new Date()
        boundary.setDate(boundary.getDate() + (t.aggregation === 'countNextNDays' ? days : -days))
        const boundaryStr = boundary.toISOString().split('T')[0]
        const todayStr = new Date().toISOString().split('T')[0]
        // countNextNDays looks forward (today..today+N); everything else looks back (today-N onwards)
        const inWindow = (when: string) => {
          const d = when.slice(0, 10)
          return t.aggregation === 'countNextNDays' ? d >= todayStr && d <= boundaryStr : d >= boundaryStr
        }
        const records = await db.ideas
          .where('type').equals(t.ideaType)
          .and(r => inWindow(r.when) && (!t.ideaStatus || r.status === t.ideaStatus))
          .toArray()
        if (t.aggregation === 'sumLastNDays') {
          value = records.length // for ideas, sum = count
        } else if (t.aggregation === 'averageLastNDays') {
          value = days > 0 ? records.length / (days / 7) : records.length // per-week average
        } else {
          value = records.length
        }
      } else if (t.source === 'words' && t.wordsProject) {
        const days = t.days ?? 7
        const cutoff = new Date()
        cutoff.setDate(cutoff.getDate() - days)
        const cutoffStr = cutoff.toISOString().split('T')[0]

        const getWordsRecords = async () => {
          if (t.wordsProject === 'All') {
            return db.words.filter(r => r.when >= cutoffStr).toArray()
          }
          return db.words.where('project').equals(t.wordsProject!).and(r => r.when >= cutoffStr).toArray()
        }

        if (t.aggregation === 'sumLast7Days' || t.aggregation === 'countLastNDays' || t.aggregation === 'sumLastNDays') {
          const records = await getWordsRecords()
          value = records.reduce((sum, r) => sum + r.words, 0)
        } else if (t.aggregation === 'averageLastNDays') {
          const records = await getWordsRecords()
          if (records.length > 0) {
            value = records.reduce((sum, r) => sum + r.words, 0) / records.length
          }
        } else if (t.aggregation === 'lastValue') {
          let records
          if (t.wordsProject === 'All') {
            records = await db.words.orderBy('when').reverse().toArray()
          } else {
            records = await db.words.where('project').equals(t.wordsProject!).reverse().sortBy('when')
          }
          value = records[0]?.words ?? null
        } else if (t.aggregation === 'averageLast3') {
          let records
          if (t.wordsProject === 'All') {
            records = await db.words.orderBy('when').reverse().toArray()
          } else {
            records = await db.words.where('project').equals(t.wordsProject!).reverse().sortBy('when')
          }
          if (records.length > 0) {
            const slice = records.slice(0, 3)
            value = slice.reduce((sum, r) => sum + r.words, 0) / slice.length
          }
        }
      } else if (t.source === 'leisure' && (t.leisurePeriod === 'Planned Queue' || t.leisurePeriod === 'Planned Queue Hours')) {
        // Leisure backlog: items still waiting to be started, as a count or total hours
        const queued = await db.leisure
          .filter(item => item.status === 'Planned' && (!t.leisureType || item.type === t.leisureType))
          .toArray()
        value = t.leisurePeriod === 'Planned Queue Hours'
          ? queued.reduce((sum, item) => sum + (item.duration ?? 0), 0) / 3600
          : queued.length
      } else if (t.source === 'leisure' && t.leisurePeriod) {
        const week = t.leisurePeriod === 'This Week'
          ? await getCurrentWeek()
          : await getLastWeek()

        if (week) {
          const weekStartStr = week.weekCommencing
          const weekEndStr = addDays(weekStartStr, 6)
          const today = todayStr()

          const items = await db.leisure
            .filter(item =>
              (item.status === 'Consumed' || item.status === 'Live') &&
              (!t.leisureType || item.type === t.leisureType) &&
              item.dateStarted !== null &&
              item.duration !== null &&
              item.duration > 0
            )
            .toArray()

          let totalSeconds = 0
          for (const item of items) {
            const itemStartStr = item.dateStarted!
            const itemEndStr = item.status === 'Live' && !item.dateEnded
              ? today
              : item.dateEnded ?? itemStartStr
            if (itemEndStr < weekStartStr || itemStartStr > weekEndStr) continue
            const overlapStartStr = itemStartStr > weekStartStr ? itemStartStr : weekStartStr
            const overlapEndStr = itemEndStr < weekEndStr ? itemEndStr : weekEndStr
            const overlapDays = daysBetweenInclusive(overlapStartStr, overlapEndStr)
            if (overlapDays <= 0) continue
            const totalDays = Math.max(1, daysBetweenInclusive(itemStartStr, itemEndStr))
            totalSeconds += (overlapDays / totalDays) * item.duration!
          }

          value = Math.round(totalSeconds / 3600) // hours
        }
      } else if (t.source === 'events') {
        const days = t.days ?? 7
        const boundary = new Date()
        boundary.setDate(boundary.getDate() + (t.aggregation === 'countNextNDays' ? days : -days))
        const boundaryStr = boundary.toISOString().split('T')[0]
        const todayStr2 = new Date().toISOString().split('T')[0]
        // Events count by when they happen(ed): Date held, falling back to Date organised
        const inWindow = (event: { date: string; dateHeld: string | null }) => {
          const d = (event.dateHeld ?? event.date).slice(0, 10)
          return t.aggregation === 'countNextNDays' ? d >= todayStr2 && d <= boundaryStr : d >= boundaryStr
        }
        value = await db.events
          .filter(e =>
            inWindow(e) &&
            (!t.eventType || e.type === t.eventType) &&
            (!t.eventStatus || e.status === t.eventStatus) &&
            (!t.eventTag || e.tags.includes(t.eventTag))
          )
          .count()
      } else if (t.source === 'habits' && t.habit) {
        const logs = await db.habitLog.where('habit').equals(t.habit).toArray()
        if (t.aggregation === 'daysSinceLast') {
          // Days since the habit was last done; never done = grey
          if (logs.length > 0) {
            const latest = logs.reduce((max, l) => (l.date > max ? l.date : max), logs[0].date)
            const today = new Date().toISOString().split('T')[0]
            value = Math.max(0, Math.round((new Date(today).getTime() - new Date(latest.slice(0, 10)).getTime()) / 86400000))
          }
        } else {
          const days = t.days ?? 7
          const cutoff = new Date()
          cutoff.setDate(cutoff.getDate() - days)
          const cutoffStr = cutoff.toISOString().split('T')[0]
          value = logs.filter(l => l.date >= cutoffStr).length
        }
      } else if (t.source === 'people') {
        const people = await db.people
          .filter(p => p.status === 'Active' && (!t.peopleCategory || p.category === t.peopleCategory))
          .toArray()
        if (t.aggregation === 'overdueCount') {
          const logs = await db.contactLog.filter(l => (l.type ?? 'Met') === 'Met').toArray()
          const latest = latestContactByPerson(logs)
          value = people.filter(p => overdueRatio(p, latest.get(p.id)) >= 1).length
        } else {
          // Distinct people met in the last N days
          const days = t.days ?? 7
          const cutoff = new Date()
          cutoff.setDate(cutoff.getDate() - days)
          const cutoffStr = cutoff.toISOString().split('T')[0]
          const ids = new Set(people.map(p => p.id))
          const logs = await db.contactLog
            .filter(l => (l.type ?? 'Met') === 'Met' && l.date >= cutoffStr && l.personId !== null && ids.has(l.personId))
            .toArray()
          value = new Set(logs.map(l => l.personId)).size
        }
      } else if (t.source === 'sugar' && t.sugarPeriod) {
        const records = await db.sugarSummary.toArray()
        const series = periodDailySeries(records, t.sugarPeriod)
        value = aggregateSeries(series, t.aggregation, t.days)
      }

      colors.set(t.id, getTrafficLightColor(value, t))
    }

    return colors
  }, [])
}

export function useCurrentWeekIdeas() {
  return useLiveQuery(async () => {
    const currentWeek = await getCurrentWeek()
    if (!currentWeek) return []
    return db.ideas.where('weekId').equals(currentWeek.id).reverse().sortBy('when')
  }, [])
}

export function useGoalsByStatus(status: LocalGoalsRecord['status']) {
  return useLiveQuery(
    () => db.goals.where('status').equals(status).toArray(),
    [status]
  )
}

export function useCurrentWeekGoals() {
  const currentWeek = useCurrentWeek()
  return useLiveQuery(
    () =>
      currentWeek
        ? db.goals.where('weekId').equals(currentWeek.id).toArray()
        : [],
    [currentWeek?.id]
  )
}

export function useNextWeekGoals() {
  const nextWeek = useNextWeek()
  return useLiveQuery(
    () =>
      nextWeek
        ? db.goals.where('weekId').equals(nextWeek.id).toArray()
        : [],
    [nextWeek?.id]
  )
}

export function useNextMonthGoals() {
  return useLiveQuery(async () => {
    const now = new Date()
    const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1)
    const nextMonthEnd = new Date(now.getFullYear(), now.getMonth() + 2, 0)

    const nextMonthStart = nextMonth.toISOString().split('T')[0]
    const nextMonthEndStr = nextMonthEnd.toISOString().split('T')[0]

    // Get monthly goals with deadline in next month
    const goals = await db.goals
      .filter((g) =>
        g.type === 'Monthly' &&
        g.deadline !== null &&
        g.deadline >= nextMonthStart &&
        g.deadline <= nextMonthEndStr
      )
      .toArray()

    return goals
  }, [])
}

export function useCurrentMonthGoals() {
  return useLiveQuery(async () => {
    const now = new Date()
    const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1)
    const currentMonthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0)

    const currentMonthStartStr = currentMonthStart.toISOString().split('T')[0]
    const currentMonthEndStr = currentMonthEnd.toISOString().split('T')[0]

    // Get live monthly goals with deadline in current month
    const goals = await db.goals
      .filter((g) =>
        g.type === 'Monthly' &&
        g.status === 'Live' &&
        g.deadline !== null &&
        g.deadline >= currentMonthStartStr &&
        g.deadline <= currentMonthEndStr
      )
      .toArray()

    return goals
  }, [])
}

// Live annual goals up to and including `year`, so goals planned for later
// years don't show up as reference for the current period.
export function useAnnualGoals(year: number) {
  return useLiveQuery(
    () =>
      db.goals
        .filter((g) => g.type === 'Annual' && g.status === 'Live' && getAnnualGoalYear(g) <= year)
        .toArray(),
    [year]
  )
}

// Helper: get the start/end YYYY-MM-DD of the quarter `offset` quarters from the
// one containing `from` (offset 0 = current quarter, 1 = next quarter).
function getQuarterRange(from: Date, offset: number): { start: string; end: string } {
  const baseQuarter = Math.floor(from.getMonth() / 3)
  const startMonth = baseQuarter * 3 + offset * 3
  const start = new Date(from.getFullYear(), startMonth, 1)
  const end = new Date(from.getFullYear(), startMonth + 3, 0)
  return {
    start: start.toISOString().split('T')[0],
    end: end.toISOString().split('T')[0],
  }
}

export function useCurrentQuarterGoals() {
  return useLiveQuery(async () => {
    const { start, end } = getQuarterRange(new Date(), 0)
    return db.goals
      .filter((g) =>
        g.type === 'Quarterly' &&
        g.deadline !== null &&
        g.deadline >= start &&
        g.deadline <= end
      )
      .toArray()
  }, [])
}

export function useNextQuarterGoals() {
  return useLiveQuery(async () => {
    const { start, end } = getQuarterRange(new Date(), 1)
    return db.goals
      .filter((g) =>
        g.type === 'Quarterly' &&
        g.deadline !== null &&
        g.deadline >= start &&
        g.deadline <= end
      )
      .toArray()
  }, [])
}

// Helper: add N days to a YYYY-MM-DD string, returns YYYY-MM-DD
function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().split('T')[0]
}

// Helper: count days between two YYYY-MM-DD strings (inclusive)
function daysBetweenInclusive(a: string, b: string): number {
  const msA = Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))
  const msB = Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10))
  return Math.round((msB - msA) / 86400000) + 1
}

// Helper: get today as YYYY-MM-DD in local time
function todayStr(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

// Count of events over the last N days ('past') or next N days ('future'),
// optionally filtered by type and status. Events count by when they happen(ed):
// Date held, falling back to Date organised.
export function useEventsCountDays(
  days: number,
  type: LocalEventsRecord['type'] | null = null,
  status: LocalEventsRecord['status'] | null = null,
  direction: 'past' | 'future' = 'past',
  tag: EventTag | null = null
) {
  const boundary = new Date()
  boundary.setDate(boundary.getDate() + (direction === 'future' ? days : -days))
  const boundaryStr = boundary.toISOString().split('T')[0]
  const todayStr = new Date().toISOString().split('T')[0]

  return useLiveQuery(
    async () => {
      const inWindow = (event: { date: string; dateHeld: string | null }) => {
        const d = (event.dateHeld ?? event.date).slice(0, 10)
        return direction === 'future' ? d >= todayStr && d <= boundaryStr : d >= boundaryStr
      }
      return db.events
        .filter(e =>
          inWindow(e) &&
          (!type || e.type === type) &&
          (!status || e.status === status) &&
          (!tag || e.tags.includes(tag))
        )
        .count()
    },
    [boundaryStr, todayStr, type, status, direction, tag]
  )
}

// Weekly leisure duration with pro-rated attribution, optionally for one leisure type
export function useWeeklyLeisureDuration(weekCommencing: string | null, type: LocalLeisureRecord['type'] | null = null) {
  const result = useLiveQuery(
    async () => {
      if (!weekCommencing) return 0

      const weekStartStr = weekCommencing
      const weekEndStr = addDays(weekCommencing, 6)
      const today = todayStr()

      const items = await db.leisure
        .filter(
          (item) =>
            (item.status === 'Consumed' || item.status === 'Live') &&
            (!type || item.type === type) &&
            item.dateStarted !== null &&
            item.duration !== null &&
            item.duration > 0
        )
        .toArray()

      let totalSeconds = 0

      for (const item of items) {
        const itemStartStr = item.dateStarted!
        const itemEndStr = item.status === 'Live' && !item.dateEnded
          ? today
          : item.dateEnded ?? itemStartStr

        // No overlap if item ends before week starts or starts after week ends
        if (itemEndStr < weekStartStr || itemStartStr > weekEndStr) continue

        const overlapStartStr = itemStartStr > weekStartStr ? itemStartStr : weekStartStr
        const overlapEndStr = itemEndStr < weekEndStr ? itemEndStr : weekEndStr

        const overlapDays = daysBetweenInclusive(overlapStartStr, overlapEndStr)
        if (overlapDays <= 0) continue

        const totalDays = Math.max(1, daysBetweenInclusive(itemStartStr, itemEndStr))
        totalSeconds += (overlapDays / totalDays) * item.duration!
      }

      return totalSeconds
    },
    [weekCommencing, type]
  )

  return {
    totalSeconds: result ?? 0,
    loading: result === undefined,
  }
}

// Sync hook
export function useSync() {
  const queryClient = useQueryClient()

  const syncMutation = useMutation({
    mutationFn: () => syncService.performFullSync(),
    onSuccess: () => {
      // Invalidate all queries to refresh from local DB
      queryClient.invalidateQueries()
    },
  })

  return {
    sync: syncMutation.mutate,
    isSyncing: syncMutation.isPending,
    error: syncMutation.error,
  }
}

// Create health record mutation
export function useCreateHealth() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalHealthRecord, 'id' | 'name' | 'createdTime'>) =>
      syncService.createHealthRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.health })
    },
  })
}

// Update health record mutation
export function useUpdateHealth() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      healthId,
      updates,
    }: {
      healthId: string
      updates: Partial<Pick<LocalHealthRecord, 'value' | 'date' | 'unitsType'>>
    }) => syncService.updateHealthRecord(healthId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.health })
    },
  })
}

// Create words record mutation
export function useCreateWords() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalWordsRecord, 'id' | 'createdTime'>) =>
      syncService.createWordsRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.words })
    },
  })
}

export function useCreatePerson() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalPersonRecord, 'id' | 'createdTime'>) =>
      syncService.createPersonRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.people })
    },
  })
}

export function useUpdatePerson() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      personId,
      updates,
    }: {
      personId: string
      updates: Partial<Pick<LocalPersonRecord, 'name' | 'category' | 'subcategory' | 'warmth' | 'notes' | 'status'>>
    }) => syncService.updatePersonRecord(personId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.people })
    },
  })
}

export function useCreateContactLog() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalContactLogRecord, 'id' | 'createdTime'>) =>
      syncService.createContactLogRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.contactLog })
    },
  })
}

export function useUpdateContactLog() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      contactLogId,
      updates,
    }: {
      contactLogId: string
      updates: Partial<Pick<LocalContactLogRecord, 'name' | 'date' | 'note'>>
    }) => syncService.updateContactLogRecord(contactLogId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.contactLog })
    },
  })
}

export function useDeleteContactLog() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (contactLogId: string) => syncService.deleteContactLogRecord(contactLogId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.contactLog })
    },
  })
}

export function useCreateMetricConfig() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalMetricConfigRecord, 'id' | 'createdTime'>) =>
      syncService.createMetricConfigRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.metricConfig })
    },
  })
}

export function useUpdateMetricConfig() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      configId,
      updates,
    }: {
      configId: string
      updates: Partial<Pick<LocalMetricConfigRecord, 'showOnHome' | 'order'>>
    }) => syncService.updateMetricConfigRecord(configId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.metricConfig })
    },
  })
}

export function useCreateMetric() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalMetricsRecord, 'id' | 'createdTime'>) =>
      syncService.createMetricsRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.metrics })
    },
  })
}

export function useUpdateMetric() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      metricId,
      updates,
    }: {
      metricId: string
      updates: Partial<Pick<LocalMetricsRecord, 'type' | 'valueNumber' | 'valueDate' | 'source'>>
    }) => syncService.updateMetricsRecord(metricId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.metrics })
    },
  })
}

export function useDeleteMetric() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (metricId: string) => syncService.deleteMetricsRecord(metricId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.metrics })
    },
  })
}

export function useCreateHabitLog() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalHabitLogRecord, 'id' | 'createdTime'>) =>
      syncService.createHabitLogRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.habitLog })
    },
  })
}

export function useUpdateHabitLog() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      habitLogId,
      updates,
    }: {
      habitLogId: string
      updates: Partial<Pick<LocalHabitLogRecord, 'name' | 'date'>>
    }) => syncService.updateHabitLogRecord(habitLogId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.habitLog })
    },
  })
}

export function useDeleteHabitLog() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (habitLogId: string) => syncService.deleteHabitLogRecord(habitLogId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.habitLog })
    },
  })
}

export function useUpdateWords() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      wordsId,
      updates,
    }: {
      wordsId: string
      updates: Partial<Pick<LocalWordsRecord, 'name' | 'words' | 'project' | 'when'>>
    }) => syncService.updateWordsRecord(wordsId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.words })
    },
  })
}

export function useDeleteWords() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (wordsId: string) => syncService.deleteWordsRecord(wordsId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.words })
    },
  })
}

// Create goal record mutation
export function useCreateGoal() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalGoalsRecord, 'id' | 'createdTime'>) =>
      syncService.createGoalRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.goals })
    },
  })
}

// Update goal status mutation
export function useUpdateGoalStatus() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      goalId,
      status,
    }: {
      goalId: string
      status: LocalGoalsRecord['status']
    }) => syncService.updateGoalStatus(goalId, status),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.goals })
    },
  })
}

// Update goal confidence mutation
export function useUpdateGoalConfidence() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      goalId,
      confidence,
    }: {
      goalId: string
      confidence: number
    }) => syncService.updateGoalConfidence(goalId, confidence),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.goals })
    },
  })
}

// Update goal details (name, area and notes) mutation
export function useUpdateGoalDetails() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      goalId,
      updates,
    }: {
      goalId: string
      updates: { name?: string; areaId?: string | null; notes?: string | null }
    }) => syncService.updateGoalDetails(goalId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.goals })
    },
  })
}

// Delete goal record mutation
export function useDeleteGoal() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (goalId: string) => syncService.deleteGoalRecord(goalId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.goals })
    },
  })
}

// Create idea record mutation
export function useCreateIdea() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalIdeasRecord, 'id' | 'createdTime'>) =>
      syncService.createIdeaRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.ideas })
    },
  })
}

// Update idea record mutation
export function useUpdateIdea() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      ideaId,
      updates,
    }: {
      ideaId: string
      updates: Partial<Pick<LocalIdeasRecord, 'name' | 'type' | 'when' | 'notes' | 'status'>>
    }) => syncService.updateIdeaRecord(ideaId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.ideas })
    },
  })
}

// Delete idea record mutation
export function useDeleteIdea() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (ideaId: string) => syncService.deleteIdeaRecord(ideaId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.ideas })
    },
  })
}

// Create rule record mutation
export function useCreateRule() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalRulesRecord, 'id' | 'createdTime'>) =>
      syncService.createRulesRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.rules })
    },
  })
}

// Update rule record mutation
export function useUpdateRule() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      ruleId,
      updates,
    }: {
      ruleId: string
      updates: Partial<Pick<LocalRulesRecord, 'name' | 'select' | 'status' | 'confidence' | 'currentConfidence' | 'deadline' | 'outputGoal' | 'exceptions' | 'notes' | 'thresholdTrigger' | 'thresholdIds' | 'order'>>
    }) => syncService.updateRulesRecord(ruleId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.rules })
    },
  })
}

// Create event record mutation
export function useCreateEvent() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalEventsRecord, 'id' | 'createdTime'>) =>
      syncService.createEventsRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.events })
    },
  })
}

// Update event record mutation
export function useUpdateEvent() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      eventId,
      updates,
    }: {
      eventId: string
      updates: Partial<Pick<LocalEventsRecord, 'name' | 'date' | 'dateHeld' | 'notes' | 'type' | 'status' | 'tags'>>
    }) => syncService.updateEventsRecord(eventId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.events })
    },
  })
}

// Create leisure record mutation
export function useCreateLeisure() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalLeisureRecord, 'id' | 'createdTime'>) =>
      syncService.createLeisureRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.leisure })
    },
  })
}

// Update leisure record mutation
export function useUpdateLeisure() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      leisureId,
      updates,
    }: {
      leisureId: string
      updates: Partial<Pick<LocalLeisureRecord, 'name' | 'status' | 'type' | 'dateStarted' | 'dateEnded' | 'url' | 'duration' | 'rating'>>
    }) => syncService.updateLeisureRecord(leisureId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.leisure })
    },
  })
}

// Delete leisure record mutation
export function useDeleteLeisure() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (leisureId: string) => syncService.deleteLeisureRecord(leisureId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.leisure })
    },
  })
}

// Average of health values over last N days
export function useHealthAverageLastDays(type: LocalHealthRecord['type'], days: number = 7) {
  const startDate = new Date()
  startDate.setDate(startDate.getDate() - days)
  const startDateStr = startDate.toISOString().split('T')[0]

  return useLiveQuery(
    async () => {
      const records = await db.health
        .where('type')
        .equals(type)
        .and((r) => r.date >= startDateStr)
        .toArray()
      if (records.length === 0) return null
      return records.reduce((sum, r) => sum + (r.value ?? 0), 0) / records.length
    },
    [type, startDateStr]
  )
}

// Sum of words for a project (or all) over last N days
export function useWordsSumLastDays(project: LocalWordsRecord['project'] | 'All', days: number = 7) {
  const startDate = new Date()
  startDate.setDate(startDate.getDate() - days)
  const startDateStr = startDate.toISOString().split('T')[0]

  return useLiveQuery(
    async () => {
      let records
      if (project === 'All') {
        records = await db.words.filter((r) => r.when >= startDateStr).toArray()
      } else {
        records = await db.words.where('project').equals(project).and((r) => r.when >= startDateStr).toArray()
      }
      return records.reduce((sum, r) => sum + (r.words ?? 0), 0)
    },
    [project, startDateStr]
  )
}

// Last recorded words value for a project (or all)
export function useLastWordsValue(project: LocalWordsRecord['project'] | 'All') {
  return useLiveQuery(
    async () => {
      let records
      if (project === 'All') {
        records = await db.words.orderBy('when').reverse().toArray()
      } else {
        records = await db.words.where('project').equals(project).reverse().sortBy('when')
      }
      if (records.length === 0) return null
      return records[0].words
    },
    [project]
  )
}

// Average of last N words entries for a project (or all)
export function useWordsAverageLast(project: LocalWordsRecord['project'] | 'All', count: number) {
  return useLiveQuery(
    async () => {
      let records
      if (project === 'All') {
        records = await db.words.orderBy('when').reverse().toArray()
      } else {
        records = await db.words.where('project').equals(project).reverse().sortBy('when')
      }
      if (records.length === 0) return null
      const slice = records.slice(0, count)
      return slice.reduce((sum, r) => sum + r.words, 0) / slice.length
    },
    [project, count]
  )
}

// Average of words for a project (or all) over last N days
export function useWordsAverageLastDays(project: LocalWordsRecord['project'] | 'All', days: number = 7) {
  const startDate = new Date()
  startDate.setDate(startDate.getDate() - days)
  const startDateStr = startDate.toISOString().split('T')[0]

  return useLiveQuery(
    async () => {
      let records
      if (project === 'All') {
        records = await db.words.filter((r) => r.when >= startDateStr).toArray()
      } else {
        records = await db.words.where('project').equals(project).and((r) => r.when >= startDateStr).toArray()
      }
      if (records.length === 0) return null
      return records.reduce((sum, r) => sum + (r.words ?? 0), 0) / records.length
    },
    [project, startDateStr]
  )
}

// Create threshold record mutation
export function useCreateThreshold() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: Omit<LocalThresholdsRecord, 'id' | 'createdTime'>) =>
      syncService.createThresholdsRecord(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.thresholds })
    },
  })
}

// Update threshold record mutation
export function useUpdateThreshold() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      thresholdId,
      updates,
    }: {
      thresholdId: string
      updates: Partial<Pick<LocalThresholdsRecord, 'name' | 'source' | 'healthType' | 'ideaType' | 'ideaStatus' | 'eventType' | 'eventStatus' | 'eventTag' | 'habit' | 'peopleCategory' | 'wordsProject' | 'leisurePeriod' | 'leisureType' | 'sugarPeriod' | 'cadence' | 'critical' | 'aggregation' | 'days' | 'redThreshold' | 'greenThreshold' | 'lowerIsBetter' | 'order' | 'ruleIds' | 'notes'>>
    }) => syncService.updateThresholdsRecord(thresholdId, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.thresholds })
    },
  })
}

// Delete threshold record mutation
export function useDeleteThreshold() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (thresholdId: string) => syncService.deleteThresholdsRecord(thresholdId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.thresholds })
    },
  })
}

// Aggregate data hooks
export function useWeeklyStats(weekId: string | null) {
  const week = useLiveQuery(
    () => (weekId ? db.weeks.get(weekId) : undefined),
    [weekId]
  )

  return {
    week,
    stats: week
      ? {
          totalWords: week.totalWords ?? 0,
          totalFiction: week.totalFiction ?? 0,
          totalBlog: week.totalBlog ?? 0,
          totalNotes: week.totalNotes ?? 0,
          averageSugar: week.averageSugar ?? 0,
          totalUnits: week.totalUnits ?? 0,
          totalReps: week.totalReps ?? 0,
          goalSuccessRate: week.goalSuccessRate ?? 0,
          totalGoals: week.totalGoals ?? 0,
          goalSuccess: week.goalSuccess ?? 0,
        }
      : null,
  }
}

// Health trends over last N days
export function useHealthTrends(type: LocalHealthRecord['type'], days: number = 30) {
  const startDate = new Date()
  startDate.setDate(startDate.getDate() - days)
  const startDateStr = startDate.toISOString().split('T')[0]

  return useLiveQuery(
    () =>
      db.health
        .where('type')
        .equals(type)
        .and((r) => r.date >= startDateStr)
        .sortBy('date'),
    [type, startDateStr]
  )
}

// Last recorded value for a health type
export function useLastHealthValue(type: LocalHealthRecord['type']) {
  return useLiveQuery(
    async () => {
      const records = await db.health
        .where('type')
        .equals(type)
        .reverse()
        .sortBy('date')
      if (records.length === 0) return null
      return records[0].value
    },
    [type]
  )
}

// Average of last N recorded values for a health type
export function useHealthAverageLast(type: LocalHealthRecord['type'], count: number) {
  return useLiveQuery(
    async () => {
      const records = await db.health
        .where('type')
        .equals(type)
        .reverse()
        .sortBy('date')
      if (records.length === 0) return null
      const slice = records.slice(0, count)
      return slice.reduce((sum, r) => sum + r.value, 0) / slice.length
    },
    [type, count]
  )
}

// Sum of health values over last N days
export function useHealthSumLastDays(type: LocalHealthRecord['type'], days: number = 7) {
  const startDate = new Date()
  startDate.setDate(startDate.getDate() - days)
  const startDateStr = startDate.toISOString().split('T')[0]

  return useLiveQuery(
    async () => {
      const records = await db.health
        .where('type')
        .equals(type)
        .and((r) => r.date >= startDateStr)
        .toArray()
      return records.reduce((sum, r) => sum + (r.value ?? 0), 0)
    },
    [type, startDateStr]
  )
}

// Count of ideas of a given type over last N days ('past') or next N days ('future'),
// optionally filtered by status
export function useIdeasCountLastDays(
  type: LocalIdeasRecord['type'],
  days: number,
  status?: LocalIdeasRecord['status'],
  direction: 'past' | 'future' = 'past'
) {
  const boundary = new Date()
  boundary.setDate(boundary.getDate() + (direction === 'future' ? days : -days))
  const boundaryStr = boundary.toISOString().split('T')[0]
  const todayStr = new Date().toISOString().split('T')[0]

  return useLiveQuery(
    async () => {
      const inWindow = (when: string) => {
        const d = when.slice(0, 10)
        return direction === 'future' ? d >= todayStr && d <= boundaryStr : d >= boundaryStr
      }
      const records = await db.ideas
        .where('type')
        .equals(type)
        .and((r) => inWindow(r.when) && (!status || r.status === status))
        .toArray()
      return records.length
    },
    [type, boundaryStr, todayStr, status, direction]
  )
}

// Words by project for current week
export function useCurrentWeekWordsByProject() {
  const currentWeek = useCurrentWeek()
  const words = useWordsByWeek(currentWeek?.id ?? null)

  const byProject = {
    Arcadia: 0,
    Blog: 0,
    Notes: 0,
    Novella: 0,
    Scoping: 0,
    Cruxes: 0,
    Systemisation: 0,
  }

  if (words) {
    words.forEach((w) => {
      byProject[w.project] += w.words
    })
  }

  return byProject
}

// Projects whose weekly totals are summed from local records
// (the Weeks table has no rollup for them, unlike the original four projects)
export const LOCAL_TOTAL_PROJECTS = ['Scoping', 'Cruxes', 'Systemisation'] as const
export type LocalTotalProject = (typeof LOCAL_TOTAL_PROJECTS)[number]

export function useLocalWordsByWeek() {
  return useLiveQuery(async () => {
    const records = await db.words.where('project').anyOf([...LOCAL_TOTAL_PROJECTS]).toArray()
    const byWeek: Record<string, Partial<Record<LocalTotalProject, number>>> = {}
    records.forEach((r) => {
      if (!r.weekId) return
      const week = (byWeek[r.weekId] ??= {})
      const project = r.project as LocalTotalProject
      week[project] = (week[project] ?? 0) + r.words
    })
    return byWeek
  })
}

// Units per week average for a given year
export function useYearlyUnitsPerWeek(year: number = 2026) {
  const yearStart = `${year}-01-01`

  const totalUnits = useLiveQuery(
    async () => {
      // Sum all Units entries on or after Jan 1 of the year
      const entries = await db.health
        .filter((h) => h.type === 'Units' && h.date >= yearStart)
        .toArray()

      return entries.reduce((sum, entry) => sum + (entry.value ?? 0), 0)
    },
    [yearStart]
  )

  // Calculate current week number of the year
  const now = new Date()
  const janFirst = new Date(year, 0, 1)
  const diffMs = now.getTime() - janFirst.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const weekNumber = Math.floor(diffDays / 7) + 1

  if (totalUnits === undefined || weekNumber <= 0) {
    return { unitsPerWeek: 0, totalUnits: 0, weekNumber: 0, loading: true }
  }

  return {
    unitsPerWeek: totalUnits / weekNumber,
    totalUnits,
    weekNumber,
    loading: false,
  }
}

// Features per week average for a given year
export function useYearlyFeaturesPerWeek(year: number = 2026) {
  const yearStart = `${year}-01-01`

  const totalFeatures = useLiveQuery(
    async () => {
      const features = await db.ideas
        .where('type')
        .equals('Feature')
        .and((idea) => idea.when >= yearStart)
        .toArray()

      return features.length
    },
    [yearStart]
  )

  // Calculate current week number of the year
  const now = new Date()
  const janFirst = new Date(year, 0, 1)
  const diffMs = now.getTime() - janFirst.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const weekNumber = Math.floor(diffDays / 7) + 1

  if (totalFeatures === undefined || weekNumber <= 0) {
    return { featuresPerWeek: 0, totalFeatures: 0, weekNumber: 0, loading: true }
  }

  return {
    featuresPerWeek: totalFeatures / weekNumber,
    totalFeatures,
    weekNumber,
    loading: false,
  }
}

// Events per week average for a given year
export function useYearlyEventsPerWeek(year: number = 2026) {
  const yearStart = `${year}-01-01`

  const totalEvents = useLiveQuery(
    async () => {
      const events = await db.events
        .filter((event) => event.date >= yearStart)
        .toArray()

      return events.length
    },
    [yearStart]
  )

  // Calculate current week number of the year
  const now = new Date()
  const janFirst = new Date(year, 0, 1)
  const diffMs = now.getTime() - janFirst.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const weekNumber = Math.floor(diffDays / 7) + 1

  if (totalEvents === undefined || weekNumber <= 0) {
    return { eventsPerWeek: 0, totalEvents: 0, weekNumber: 0, loading: true }
  }

  return {
    eventsPerWeek: totalEvents / weekNumber,
    totalEvents,
    weekNumber,
    loading: false,
  }
}

// Words per week average for a given year
export function useYearlyWordsPerWeek(year: number = 2026) {
  const yearStart = `${year}-01-01`

  const totalWords = useLiveQuery(
    async () => {
      const words = await db.words
        .filter((w) => w.when >= yearStart)
        .toArray()

      return words.reduce((sum, w) => sum + (w.words ?? 0), 0)
    },
    [yearStart]
  )

  // Calculate current week number of the year
  const now = new Date()
  const janFirst = new Date(year, 0, 1)
  const diffMs = now.getTime() - janFirst.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const weekNumber = Math.floor(diffDays / 7) + 1

  if (totalWords === undefined || weekNumber <= 0) {
    return { wordsPerWeek: 0, totalWords: 0, weekNumber: 0, loading: true }
  }

  return {
    wordsPerWeek: totalWords / weekNumber,
    totalWords,
    weekNumber,
    loading: false,
  }
}

// Revelations per week average for a given year
export function useYearlyRevelationsPerWeek(year: number = 2026) {
  const yearStart = `${year}-01-01`

  const totalRevelations = useLiveQuery(
    async () => {
      const revelations = await db.ideas
        .where('type')
        .equals('Revelation')
        .and((idea) => idea.when >= yearStart)
        .toArray()

      return revelations.length
    },
    [yearStart]
  )

  // Calculate current week number of the year
  const now = new Date()
  const janFirst = new Date(year, 0, 1)
  const diffMs = now.getTime() - janFirst.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const weekNumber = Math.floor(diffDays / 7) + 1

  if (totalRevelations === undefined || weekNumber <= 0) {
    return { revelationsPerWeek: 0, totalRevelations: 0, weekNumber: 0, loading: true }
  }

  return {
    revelationsPerWeek: totalRevelations / weekNumber,
    totalRevelations,
    weekNumber,
    loading: false,
  }
}

// Cruxes per week average for a given year
export function useYearlyCruxesPerWeek(year: number = 2026) {
  const yearStart = `${year}-01-01`

  const totalCruxes = useLiveQuery(
    async () => {
      const cruxes = await db.ideas
        .where('type')
        .equals('Crux')
        .and((idea) => idea.when >= yearStart)
        .toArray()

      return cruxes.length
    },
    [yearStart]
  )

  // Calculate current week number of the year
  const now = new Date()
  const janFirst = new Date(year, 0, 1)
  const diffMs = now.getTime() - janFirst.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const weekNumber = Math.floor(diffDays / 7) + 1

  if (totalCruxes === undefined || weekNumber <= 0) {
    return { cruxesPerWeek: 0, totalCruxes: 0, weekNumber: 0, loading: true }
  }

  return {
    cruxesPerWeek: totalCruxes / weekNumber,
    totalCruxes,
    weekNumber,
    loading: false,
  }
}

// Reps per week average for a given year
export function useYearlyRepsPerWeek(year: number = 2026) {
  const yearStart = `${year}-01-01`

  const totalReps = useLiveQuery(
    async () => {
      // Sum all Reps entries on or after Jan 1 of the year
      const entries = await db.health
        .filter((h) => h.type === 'Reps' && h.date >= yearStart)
        .toArray()

      return entries.reduce((sum, entry) => sum + (entry.value ?? 0), 0)
    },
    [yearStart]
  )

  // Calculate current week number of the year
  const now = new Date()
  const janFirst = new Date(year, 0, 1)
  const diffMs = now.getTime() - janFirst.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const weekNumber = Math.floor(diffDays / 7) + 1

  if (totalReps === undefined || weekNumber <= 0) {
    return { repsPerWeek: 0, totalReps: 0, weekNumber: 0, loading: true }
  }

  return {
    repsPerWeek: totalReps / weekNumber,
    totalReps,
    weekNumber,
    loading: false,
  }
}

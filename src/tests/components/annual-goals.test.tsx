import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AnnualGoals } from '@/pages/AnnualGoals'

const createGoal = vi.hoisted(() => vi.fn())
const goal = (id: string, createdTime: string, deadline: string | null) => ({
  id, name: id, type: 'Annual', status: 'Live', weekId: null, areaId: null,
  initialConfidence: null, currentConfidence: null, deadline, notes: null, createdTime,
})

vi.mock('@/hooks/useAirtableData', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false })
  return {
    useGoals: () => [
      goal('Undated 2026 goal', '2026-02-01T12:00:00Z', null),
      goal('Planned 2027 goal', '2026-12-20T12:00:00Z', '2027-12-31'),
    ],
    useAreas: () => [],
    useCurrentWeek: () => ({ id: 'week1' }),
    useCreateGoal: () => ({ mutateAsync: createGoal, isPending: false }),
    useUpdateGoalStatus: mutation,
    useUpdateGoalDetails: mutation,
    useUpdateGoalConfidence: mutation,
    useDeleteGoal: mutation,
  }
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-28T12:00:00Z'))
  createGoal.mockReset().mockResolvedValue({})
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const show = (yearOffset?: number) =>
  render(<MemoryRouter><AnnualGoals yearOffset={yearOffset} /></MemoryRouter>)

const add = (year: number) => {
  fireEvent.click(screen.getByText(`+ Add ${year} Goal`))
  fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'New goal' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add Goal' }))
}

it('separates this year from next year', () => {
  show()
  expect(screen.getByText('Undated 2026 goal')).toBeInTheDocument()
  expect(screen.queryByText('Planned 2027 goal')).toBeNull()
  cleanup()
  show(1)
  expect(screen.getByText('Planned 2027 goal')).toBeInTheDocument()
  expect(screen.queryByText('Undated 2026 goal')).toBeNull()
})

it('shows planned goals under This Year after the year rolls over', () => {
  vi.setSystemTime(new Date('2027-01-02T12:00:00Z'))
  show()
  expect(screen.getByText('Planned 2027 goal')).toBeInTheDocument()
})

it('dates next-year goals to the end of that year, unlinked from this week', async () => {
  show(1)
  add(2027)
  await waitFor(() => expect(createGoal).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'New goal', type: 'Annual', deadline: '2027-12-31', weekId: null })
  ))
})

it('leaves this-year goal creation unchanged', async () => {
  show()
  add(2026)
  await waitFor(() => expect(createGoal).toHaveBeenCalledWith(
    expect.objectContaining({ deadline: null, weekId: 'week1' })
  ))
})

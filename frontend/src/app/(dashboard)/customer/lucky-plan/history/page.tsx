'use client'

import { useEffect, useState } from 'react'
import { luckyPlanService, WaiverHistory } from '@/services/lucky-plan'
import Link from 'next/link'

export default function WaiverHistoryPage() {
  const [waivers, setWaivers] = useState<WaiverHistory[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)
  const [totalSaved, setTotalSaved] = useState(0)
  const limit = 20

  useEffect(() => {
    const fetchWaivers = async () => {
      try {
        setLoading(true)
        const data = await luckyPlanService.getWaiverHistory(limit, offset)
        setWaivers(data.results)
        const total = data.results.reduce((sum, w) => sum + w.waiver_amount, 0)
        setTotalSaved(total)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch waivers')
      } finally {
        setLoading(false)
      }
    }

    fetchWaivers()
  }, [offset])

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary"></div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-background px-3.5 py-5 sm:px-6 md:p-10">
      <div className="max-w-6xl mx-auto">
        {/* Header */}
        <div className="mb-6">
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground mb-1.5 break-words">EMI Waiver History</h1>
          <p className="text-sm text-muted-foreground">Track all promotional benefit EMI waivers you&apos;ve received through SFEMI</p>
        </div>

        {/* Summary Card */}
        <div className="bg-gradient-to-r from-green-600 to-emerald-600 rounded-2xl shadow-sm p-5 sm:p-7 mb-6 text-white">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 sm:gap-6">
            <div>
              <p className="text-green-100 text-xs sm:text-sm mb-1">Total Waivers Received</p>
              <p className="text-2xl sm:text-3xl font-bold tabular-nums">{waivers.length}</p>
            </div>
            <div>
              <p className="text-green-100 text-xs sm:text-sm mb-1">Total Amount Saved</p>
              <p className="text-2xl sm:text-3xl font-bold tabular-nums break-words">₹{totalSaved.toLocaleString('en-IN')}</p>
            </div>
            <div>
              <p className="text-green-100 text-xs sm:text-sm mb-1">Average Waiver</p>
              <p className="text-2xl sm:text-3xl font-bold tabular-nums break-words">
                ₹{(totalSaved / (waivers.length || 1)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
              </p>
            </div>
          </div>
        </div>

        {error && (
          <div className="bg-red-50 dark:bg-red-950/30 border-l-4 border-red-500 p-4 mb-6 rounded-xl">
            <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
          </div>
        )}

        {/* Waivers List / Table */}
        {waivers.length > 0 ? (
          <>
            {/* Mobile Cards */}
            <div className="space-y-2.5 md:hidden mb-6">
              {waivers.map((waiver) => {
                const savingsPercent = ((waiver.waiver_amount / waiver.emi_amount) * 100).toFixed(0);
                const isSettled = waiver.settlement_status === 'SETTLED';
                return (
                  <div key={`m-${waiver.id}`} className="rounded-2xl border border-border bg-card p-4 shadow-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-sm font-bold text-foreground">
                        {new Date(waiver.draw_date).toLocaleDateString('en-IN', {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric'
                        })}
                      </div>
                      {isSettled ? (
                        <span className="shrink-0 inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                          ✓ Settled
                        </span>
                      ) : (
                        <span className="shrink-0 inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                          ⏳ Processing
                        </span>
                      )}
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-2 border-t border-border/60 pt-2.5 text-xs">
                      <div>
                        <span className="text-muted-foreground">EMI</span>
                        <div className="mt-0.5 font-semibold text-foreground tabular-nums break-words">₹{waiver.emi_amount.toLocaleString('en-IN')}</div>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Waived</span>
                        <div className="mt-0.5 font-bold text-emerald-600 dark:text-emerald-400 tabular-nums break-words">₹{waiver.waiver_amount.toLocaleString('en-IN')}</div>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Savings</span>
                        <div className="mt-0.5 font-semibold text-foreground tabular-nums">{savingsPercent}%</div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block bg-card rounded-2xl border border-border shadow-sm overflow-hidden mb-8">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-muted/50 border-b border-border">
                    <tr>
                      <th className="px-6 py-4 text-left text-sm font-semibold text-foreground">Selection Date</th>
                      <th className="px-6 py-4 text-left text-sm font-semibold text-foreground">EMI Amount</th>
                      <th className="px-6 py-4 text-left text-sm font-semibold text-foreground">Waiver Amount</th>
                      <th className="px-6 py-4 text-left text-sm font-semibold text-foreground">Savings %</th>
                      <th className="px-6 py-4 text-left text-sm font-semibold text-foreground">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {waivers.map((waiver) => {
                      const savingsPercent = ((waiver.waiver_amount / waiver.emi_amount) * 100).toFixed(0)
                      const isSettled = waiver.settlement_status === 'SETTLED'

                      return (
                        <tr key={waiver.id} className="hover:bg-muted/30 transition">
                          <td className="px-6 py-4 text-foreground">
                            {new Date(waiver.draw_date).toLocaleDateString('en-IN', {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric'
                            })}
                          </td>
                          <td className="px-6 py-4 text-foreground font-semibold tabular-nums">
                            ₹{waiver.emi_amount.toLocaleString('en-IN')}
                          </td>
                          <td className="px-6 py-4 text-emerald-600 dark:text-emerald-400 font-bold tabular-nums">
                            ₹{waiver.waiver_amount.toLocaleString('en-IN')}
                          </td>
                          <td className="px-6 py-4 text-foreground tabular-nums">
                            {savingsPercent}%
                          </td>
                          <td className="px-6 py-4">
                            {isSettled ? (
                              <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                                ✓ Settled
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                                ⏳ Processing
                              </span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : (
          <div className="bg-card border border-border rounded-2xl shadow-sm p-8 sm:p-12 text-center mb-6">
            <svg className="w-12 h-12 sm:w-16 sm:h-16 mx-auto text-muted-foreground mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <h3 className="text-lg sm:text-xl font-semibold text-foreground mb-2">No Waivers Yet</h3>
            <p className="text-sm text-muted-foreground mb-6">No promotional benefit EMI waivers have been awarded to your account yet.</p>
            <Link
              href="/customer/lucky-plan/eligibility"
              className="inline-block bg-primary hover:bg-primary/90 text-primary-foreground font-semibold py-2.5 px-6 rounded-xl transition"
            >
              Check Your Eligibility
            </Link>
          </div>
        )}

        {/* Pagination */}
        {waivers.length > 0 && (
          <div className="flex justify-between items-center mb-8">
            <button
              onClick={() => setOffset(Math.max(0, offset - limit))}
              disabled={offset === 0}
              className="px-6 py-2 bg-gray-200 hover:bg-gray-300 disabled:opacity-50 text-gray-900 font-semibold rounded-lg transition"
            >
              Previous
            </button>
            <span className="text-gray-600">
              Showing {offset + 1} - {offset + waivers.length}
            </span>
            <button
              onClick={() => setOffset(offset + limit)}
              disabled={waivers.length < limit}
              className="px-6 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold rounded-lg transition"
            >
              Next
            </button>
          </div>
        )}

        {/* Benefits Info */}
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-8 mb-8">
          <h3 className="text-xl font-bold text-gray-900 mb-4">How EMI Waivers Work</h3>
          <ul className="space-y-3 text-gray-700">
            <li className="flex gap-3">
              <span className="text-blue-600 font-bold">1.</span>
              <span>You hold a unique SFEMI ID for each subscription</span>
            </li>
            <li className="flex gap-3">
              <span className="text-blue-600 font-bold">2.</span>
              <span>Each SFEMI ID is entered into our monthly SFEMI Promotional Benefit Selection</span>
            </li>
            <li className="flex gap-3">
              <span className="text-blue-600 font-bold">3.</span>
              <span>Benefit recipients have remaining future EMI installments waived automatically</span>
            </li>
            <li className="flex gap-3">
              <span className="text-blue-600 font-bold">4.</span>
              <span>The waiver is settled within 7 days of benefit selection</span>
            </li>
          </ul>
        </div>

        {/* Navigation */}
        <div className="flex gap-4">
          <Link
            href="/customer/lucky-plan/eligibility"
            className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-900 font-semibold py-3 rounded-lg transition text-center"
          >
            Check Eligibility
          </Link>
          <Link
            href="/customer/lucky-plan/results"
            className="flex-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-lg transition text-center"
          >
            View Benefit Results
          </Link>
        </div>
      </div>
    </div>
  )
}

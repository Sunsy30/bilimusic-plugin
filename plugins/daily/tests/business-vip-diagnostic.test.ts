import {describe, expect, it} from 'vitest'
import {diagnosticPanelProps} from '../src/business/props.ts'
import {accountEntitlementStatus, dailySongsDiagnosticSummary} from '../src/business/vipDiagnostic.ts'
import {DIAGNOSTIC_NOTE, DIAGNOSTIC_SONGS_UNAVAILABLE, type DailyDiagnosticView} from '../src/viewState.ts'

describe('VIP diagnostic interpretation', () => {
  it('classifies account entitlement from the approved leaves only', () => {
    expect(
      accountEntitlementStatus({
        profile: {
          vipType: 11,
          vipRights: {
            associator: {rights: true},
            musicPackage: {rights: true},
            redplus: {rights: false},
            redVipLevel: 7
          }
        }
      })
    ).toBe('active')
    expect(
      accountEntitlementStatus({
        profile: {
          vipType: 0,
          vipRights: {
            associator: {rights: false},
            musicPackage: {rights: false},
            redplus: {rights: false}
          }
        }
      })
    ).toBe('inactive')
    expect(accountEntitlementStatus({profile: {vipType: 0, vipRights: {redplus: {rights: true}}}})).toBe('active')
    expect(accountEntitlementStatus({profile: {vipRights: {musicPackage: {rights: false}}}})).toBe('inactive')
    expect(accountEntitlementStatus({profile: {vipRights: {redVipLevel: 7}}})).toBe('unknown')
    expect(accountEntitlementStatus({profile: {}})).toBe('unknown')
    expect(
      accountEntitlementStatus({
        profile: {vipType: '11', vipRights: {associator: {rights: 'true'}}, phone: 'hidden'},
        cookie: 'hidden'
      })
    ).toBe('unknown')
    expect(accountEntitlementStatus(null)).toBe('unknown')
  })

  it('counts marked songs once from fee or privilege.fee and tolerates missing fields', () => {
    expect(
      dailySongsDiagnosticSummary({
        data: {
          dailySongs: [
            {fee: 1, privilege: {fee: 1, st: 0, pl: 128000, fl: 320000, maxbr: 999000}},
            {fee: 0, privilege: {fee: 0}},
            {fee: 0, privilege: {fee: 1}},
            {fee: 1},
            {},
            null
          ]
        }
      })
    ).toEqual({total: 6, marked: 3})
    expect(dailySongsDiagnosticSummary({data: {dailySongs: []}})).toEqual({total: 0, marked: 0})
    expect(dailySongsDiagnosticSummary({data: {dailySongs: null}})).toBeNull()
    expect(dailySongsDiagnosticSummary({data: {}})).toBeNull()
    expect(dailySongsDiagnosticSummary(null)).toBeNull()
  })

  it('formats only non-sensitive summary text for the diagnostic panel', () => {
    const view: DailyDiagnosticView = {
      open: true,
      accountStatus: 'active',
      songTotal: 30,
      songMarked: 4
    }
    expect(diagnosticPanelProps(view)).toEqual({
      open: true,
      title: '推荐诊断',
      accountText: '账号会员状态：生效',
      songsText: '本次 30 首中带会员标记 4 首',
      note: DIAGNOSTIC_NOTE,
      closeButton: {
        label: '关闭',
        accessibilityLabel: '关闭推荐诊断',
        icon: 'close',
        disabled: false,
        action: 'diagnosticClose'
      }
    })
    expect(diagnosticPanelProps({...view, accountStatus: 'inactive'}).accountText).toBe('账号会员状态：未生效')
    expect(diagnosticPanelProps({...view, accountStatus: 'unknown'}).accountText).toBe('账号会员状态：未知')
    expect(diagnosticPanelProps({...view, songTotal: null, songMarked: null}).songsText).toBe(
      DIAGNOSTIC_SONGS_UNAVAILABLE
    )
    expect(JSON.stringify(diagnosticPanelProps(view))).not.toMatch(/vipRights|profile|cookie|token|dailySongs/i)
  })
})

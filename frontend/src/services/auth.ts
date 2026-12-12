/**
 * Driver accounts.
 *
 * `AuthService` is the interface the screens use. `LocalAuthService` is a clearly labelled
 * development adapter that keeps accounts on this device, because the back end has no
 * account API yet. It has no SMS gateway (the OTP is shown on screen, marked as development)
 * and no hospital administrator (approval happens automatically, marked as development).
 * Replace it with a server-backed implementation of the same interface.
 */
import { config } from '../config'
import { hashPin, randomDigits, randomHex, safeEqual } from '../lib/crypto'
import { load, remove, save } from '../lib/storage'
import type { Driver, Session } from '../types'

export type AuthErrorCode =
  | 'invalid_mobile'
  | 'invalid_pin'
  | 'pin_mismatch'
  | 'missing_fields'
  | 'duplicate_employee'
  | 'duplicate_mobile'
  | 'otp_invalid'
  | 'otp_expired'
  | 'wrong_credentials'
  | 'locked'
  | 'not_found'
  | 'rejected'

export class AuthError extends Error {
  code: AuthErrorCode
  constructor(code: AuthErrorCode) {
    super(code)
    this.code = code
  }
}

export type OtpPurpose = 'register' | 'reset_pin' | 'change_mobile'
export type OtpRequest = { requestId: string; expiresAt: number; devCode?: string }

export type RegisterInput = { fullName: string; mobile: string; hospitalId: string; employeeId: string; pin: string }

export interface AuthService {
  readonly mode: 'development' | 'server'
  requestOtp(mobile: string, purpose: OtpPurpose): Promise<OtpRequest>
  verifyOtp(requestId: string, code: string): Promise<void>
  register(input: RegisterInput, otpRequestId: string): Promise<Driver>
  checkApproval(driverId: string): Promise<Driver>
  login(employeeId: string, pin: string): Promise<{ session: Session; driver: Driver }>
  restore(): Promise<{ session: Session; driver: Driver } | null>
  logout(): Promise<void>
  resetPin(employeeId: string, mobile: string, otpRequestId: string, newPin: string): Promise<void>
  updateName(driverId: string, fullName: string): Promise<Driver>
  changeMobile(driverId: string, newMobile: string, otpRequestId: string): Promise<Driver>
}

export const isValidMobile = (m: string) => /^[6-9]\d{9}$/.test(m)
export const isValidPin = (p: string) => /^\d{4}$/.test(p)

type StoredDriver = Driver & { pinHash: string; salt: string; failedAttempts: number; lockedUntil: number }
type StoredOtp = { requestId: string; mobile: string; purpose: OtpPurpose; code: string; expiresAt: number; verified: boolean }

const AUTO_APPROVE_MS = 4_000
const MAX_ATTEMPTS = 5
const LOCK_MS = 5 * 60_000

class LocalAuthService implements AuthService {
  readonly mode = 'development' as const

  private drivers(): StoredDriver[] {
    return load<StoredDriver[]>('dev.drivers', [])
  }
  private saveDrivers(list: StoredDriver[]) {
    save('dev.drivers', list)
  }
  private otps(): StoredOtp[] {
    return load<StoredOtp[]>('dev.otps', []).filter((o) => o.expiresAt > Date.now() - 60 * 60_000)
  }
  private public(d: StoredDriver): Driver {
    const { pinHash: _h, salt: _s, failedAttempts: _f, lockedUntil: _l, ...rest } = d
    return rest
  }
  private update(driverId: string, patch: Partial<StoredDriver>): StoredDriver {
    const list = this.drivers()
    const i = list.findIndex((d) => d.driverId === driverId)
    if (i < 0) throw new AuthError('not_found')
    list[i] = { ...list[i], ...patch }
    this.saveDrivers(list)
    return list[i]
  }
  private consumeOtp(requestId: string, mobile: string, purpose: OtpPurpose) {
    const otp = this.otps().find((o) => o.requestId === requestId)
    if (!otp || !otp.verified || otp.mobile !== mobile || otp.purpose !== purpose) throw new AuthError('otp_invalid')
    save('dev.otps', this.otps().filter((o) => o.requestId !== requestId))
  }

  async requestOtp(mobile: string, purpose: OtpPurpose): Promise<OtpRequest> {
    if (!isValidMobile(mobile)) throw new AuthError('invalid_mobile')
    const otp: StoredOtp = { requestId: randomHex(8), mobile, purpose, code: randomDigits(6), expiresAt: Date.now() + 5 * 60_000, verified: false }
    save('dev.otps', [...this.otps(), otp])
    return { requestId: otp.requestId, expiresAt: otp.expiresAt, devCode: otp.code }
  }

  async verifyOtp(requestId: string, code: string): Promise<void> {
    const list = this.otps()
    const otp = list.find((o) => o.requestId === requestId)
    if (!otp) throw new AuthError('otp_invalid')
    if (otp.expiresAt < Date.now()) throw new AuthError('otp_expired')
    if (!safeEqual(otp.code, code.trim())) throw new AuthError('otp_invalid')
    otp.verified = true
    save('dev.otps', list)
  }

  async register(input: RegisterInput, otpRequestId: string): Promise<Driver> {
    const fullName = input.fullName.trim()
    const employeeId = input.employeeId.trim().toUpperCase()
    if (!fullName || !employeeId || !input.hospitalId) throw new AuthError('missing_fields')
    if (!isValidMobile(input.mobile)) throw new AuthError('invalid_mobile')
    if (!isValidPin(input.pin)) throw new AuthError('invalid_pin')
    const list = this.drivers()
    if (list.some((d) => d.employeeId === employeeId)) throw new AuthError('duplicate_employee')
    if (list.some((d) => d.mobile === input.mobile)) throw new AuthError('duplicate_mobile')
    this.consumeOtp(otpRequestId, input.mobile, 'register')
    const salt = randomHex(16)
    const driver: StoredDriver = {
      driverId: `drv_${randomHex(6)}`,
      fullName,
      mobile: input.mobile,
      employeeId,
      hospitalId: input.hospitalId,
      approval: 'pending',
      createdAt: Date.now(),
      pinHash: await hashPin(input.pin, salt),
      salt,
      failedAttempts: 0,
      lockedUntil: 0,
    }
    this.saveDrivers([...list, driver])
    return this.public(driver)
  }

  /** Development only: with no hospital administrator connected, approval is automatic after a few seconds. */
  async checkApproval(driverId: string): Promise<Driver> {
    const d = this.drivers().find((x) => x.driverId === driverId)
    if (!d) throw new AuthError('not_found')
    if (d.approval === 'pending' && Date.now() - d.createdAt > AUTO_APPROVE_MS) {
      return this.public(this.update(driverId, { approval: 'approved', approvedAt: Date.now() }))
    }
    return this.public(d)
  }

  async login(employeeIdRaw: string, pin: string): Promise<{ session: Session; driver: Driver }> {
    const employeeId = employeeIdRaw.trim().toUpperCase()
    const d = this.drivers().find((x) => x.employeeId === employeeId)
    if (!d) {
      await hashPin(pin || '0000', randomHex(16)) // same work either way, so timing does not reveal accounts
      throw new AuthError('wrong_credentials')
    }
    if (d.lockedUntil > Date.now()) throw new AuthError('locked')
    if (d.approval === 'rejected') throw new AuthError('rejected')
    if (!safeEqual(await hashPin(pin, d.salt), d.pinHash)) {
      const failed = d.failedAttempts + 1
      this.update(d.driverId, failed >= MAX_ATTEMPTS ? { failedAttempts: 0, lockedUntil: Date.now() + LOCK_MS } : { failedAttempts: failed })
      throw new AuthError(failed >= MAX_ATTEMPTS ? 'locked' : 'wrong_credentials')
    }
    this.update(d.driverId, { failedAttempts: 0, lockedUntil: 0 })
    const session: Session = { token: randomHex(24), driverId: d.driverId, expiresAt: Date.now() + config.sessionHours * 3_600_000 }
    save('session', session)
    return { session, driver: this.public(d) }
  }

  async restore() {
    const session = load<Session | null>('session', null)
    if (!session || session.expiresAt < Date.now()) {
      remove('session')
      return null
    }
    const d = this.drivers().find((x) => x.driverId === session.driverId)
    if (!d) return null
    return { session, driver: this.public(d) }
  }

  async logout() {
    remove('session')
  }

  async resetPin(employeeIdRaw: string, mobile: string, otpRequestId: string, newPin: string) {
    if (!isValidPin(newPin)) throw new AuthError('invalid_pin')
    const d = this.drivers().find((x) => x.employeeId === employeeIdRaw.trim().toUpperCase() && x.mobile === mobile)
    if (!d) throw new AuthError('not_found')
    this.consumeOtp(otpRequestId, mobile, 'reset_pin')
    const salt = randomHex(16)
    this.update(d.driverId, { salt, pinHash: await hashPin(newPin, salt), failedAttempts: 0, lockedUntil: 0 })
  }

  async updateName(driverId: string, fullName: string) {
    if (!fullName.trim()) throw new AuthError('missing_fields')
    return this.public(this.update(driverId, { fullName: fullName.trim() }))
  }

  async changeMobile(driverId: string, newMobile: string, otpRequestId: string) {
    if (!isValidMobile(newMobile)) throw new AuthError('invalid_mobile')
    if (this.drivers().some((d) => d.mobile === newMobile && d.driverId !== driverId)) throw new AuthError('duplicate_mobile')
    this.consumeOtp(otpRequestId, newMobile, 'change_mobile')
    return this.public(this.update(driverId, { mobile: newMobile }))
  }
}

export const authService: AuthService = new LocalAuthService()

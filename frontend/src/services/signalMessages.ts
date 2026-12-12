/**
 * Messages between the demo signals, for the demo map in the control room (Demo 02). Each one
 * is a pulse travelling along the demo route from one point to another, with a small label.
 * Everything here is SIMULATED: demo signals on a demo route, never real signal control.
 *
 * Request, ack and passed pulses come from the demo events the server already sends. The
 * heartbeats are ILLUSTRATIVE ONLY: the back end has no signal network with heartbeats yet
 * (task R3), so the front end makes them up on a timer while a demo runs. Once the server sends
 * real heartbeat or message events, turn them into SignalMessages next to messagesForEvent and
 * drop illustrativeHeartbeats; the map draws whatever SignalMessages it is given.
 */
import type { DemoEvent, DemoRoute, ScenarioId } from './demo'

export type MessageKind = 'heartbeat' | 'request' | 'ack' | 'passed'

/** A message from one point on the route to another, both in route metres as the server counts them. */
export type SignalMessage = { kind: MessageKind; fromM: number; toM: number; fromId: string; toId: string }

export const messageLabel: Record<MessageKind, string> = { heartbeat: 'heartbeat', request: 'request', ack: 'ack', passed: 'passed' }

/** Without ALIVE there is no ALIVE network, so no messages at all, not even heartbeats. */
export const hasSignalNetwork = (scenario: ScenarioId | null | undefined) => !!scenario && scenario !== 'without-alive'

/**
 * The messages one demo event stands for:
 *   requested  a request to that signal, relayed from the previous signal over LoRa, otherwise
 *              from the ambulance (sent through the server)
 *   green      an ack back the same way
 *   passed / restored  a "passed" hand-on from that signal to the next one
 * ambulanceM is where the ambulance is along the route when the event comes in.
 */
export function messagesForEvent(e: DemoEvent, route: DemoRoute, scenario: ScenarioId, ambulanceM: number): SignalMessage[] {
  if (!hasSignalNetwork(scenario) || e.kind !== 'signal' || !e.signalId) return []
  const i = route.signals.findIndex((s) => s.id === e.signalId)
  if (i < 0) return []
  const sig = route.signals[i]
  const prev = route.signals[i - 1]
  const next = route.signals[i + 1]
  // Over LoRa the request hops from the neighbour behind; the first signal has none, so it comes from the ambulance.
  const source = e.via === 'lora' && prev ? { m: prev.distanceAlongM, id: prev.id } : { m: ambulanceM, id: 'ambulance' }
  const here = { m: sig.distanceAlongM, id: sig.id }
  switch (e.state) {
    case 'requested':
      return [{ kind: 'request', fromM: source.m, toM: here.m, fromId: source.id, toId: here.id }]
    case 'green':
      return [{ kind: 'ack', fromM: here.m, toM: source.m, fromId: here.id, toId: source.id }]
    case 'passed':
    case 'restored':
      return next ? [{ kind: 'passed', fromM: here.m, toM: next.distanceAlongM, fromId: here.id, toId: next.id }] : []
    default:
      return []
  }
}

/**
 * ILLUSTRATIVE heartbeats (see the note at the top): beat number n goes between one pair of
 * neighbouring signals, taking the pairs in turn and changing direction each round, so the
 * whole chain shows a light, steady pulse.
 */
export function illustrativeHeartbeat(route: DemoRoute, n: number): SignalMessage | null {
  const pairs = route.signals.length - 1
  if (pairs < 1) return null
  const a = route.signals[n % pairs]
  const b = route.signals[(n % pairs) + 1]
  const back = Math.floor(n / pairs) % 2 === 1
  const [from, to] = back ? [b, a] : [a, b]
  return { kind: 'heartbeat', fromM: from.distanceAlongM, toM: to.distanceAlongM, fromId: from.id, toId: to.id }
}

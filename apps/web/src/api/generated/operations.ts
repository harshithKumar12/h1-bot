// AUTO-GENERATED from packages/contracts/openapi/api.yaml — do not edit by hand.
// Regenerate with `bun run generate:api`.

export interface ContractOperation {
  readonly method: string
  readonly path: string
  readonly status: number
  readonly auth: boolean
  readonly pathParams: readonly string[]
  readonly requestType: string | null
  readonly responseType: string | null
}

export const CONTRACT_OPERATIONS = {
  postAccountSignup: {
    method: "POST",
    path: "/account/signup",
    status: 201,
    auth: false,
    pathParams: [],
    requestType: "SignupRequest",
    responseType: "AuthSession",
  },
  postAccountLogin: {
    method: "POST",
    path: "/account/login",
    status: 200,
    auth: false,
    pathParams: [],
    requestType: "LoginRequest",
    responseType: "AuthSession",
  },
  getAccount: {
    method: "GET",
    path: "/account",
    status: 200,
    auth: true,
    pathParams: [],
    requestType: null,
    responseType: "AccountProfile",
  },
  patchAccount: {
    method: "PATCH",
    path: "/account",
    status: 200,
    auth: true,
    pathParams: [],
    requestType: "AccountProfileUpdate",
    responseType: "AccountProfile",
  },
  postLogout: {
    method: "POST",
    path: "/logout",
    status: 204,
    auth: true,
    pathParams: [],
    requestType: null,
    responseType: null,
  },
  getDevice: {
    method: "GET",
    path: "/device",
    status: 200,
    auth: true,
    pathParams: [],
    requestType: null,
    responseType: "Array<Device>",
  },
  postDevicePair: {
    method: "POST",
    path: "/device/pair",
    status: 200,
    auth: true,
    pathParams: [],
    requestType: "PairRequest",
    responseType: "Device",
  },
  postDevicesPairingCodes: {
    method: "POST",
    path: "/devices/pairing-codes",
    status: 201,
    auth: true,
    pathParams: [],
    requestType: null,
    responseType: "PairingCode",
  },
  deleteDeviceByDeviceId: {
    method: "DELETE",
    path: "/device/{deviceId}",
    status: 204,
    auth: true,
    pathParams: ["deviceId"],
    requestType: null,
    responseType: null,
  },
  getEntitlement: {
    method: "GET",
    path: "/entitlement",
    status: 200,
    auth: true,
    pathParams: [],
    requestType: null,
    responseType: "Entitlement",
  },
  postBillingWebhook: {
    method: "POST",
    path: "/billing-webhook",
    status: 200,
    auth: false,
    pathParams: [],
    requestType: "BillingWebhookEvent",
    responseType: null,
  },
  postBillingCheckoutSessions: {
    method: "POST",
    path: "/billing/checkout-sessions",
    status: 201,
    auth: true,
    pathParams: [],
    requestType: "CheckoutRequest",
    responseType: "CheckoutSession",
  },
  postBillingPortalSessions: {
    method: "POST",
    path: "/billing/portal-sessions",
    status: 201,
    auth: true,
    pathParams: [],
    requestType: null,
    responseType: "PortalSession",
  },
  getDownloads: {
    method: "GET",
    path: "/downloads",
    status: 200,
    auth: false,
    pathParams: [],
    requestType: null,
    responseType: "Downloads",
  },
} as const satisfies Record<string, ContractOperation>

export type ContractOperationKey = keyof typeof CONTRACT_OPERATIONS

export const CONTRACT_PATHS: readonly string[] = [
  "/account/signup",
  "/account/login",
  "/account",
  "/logout",
  "/device",
  "/device/pair",
  "/devices/pairing-codes",
  "/device/{deviceId}",
  "/entitlement",
  "/billing-webhook",
  "/billing/checkout-sessions",
  "/billing/portal-sessions",
  "/downloads",
]


export class AuthorizationError extends Error { constructor() { super('El servidor debe renovar la autorización de Google. Reintentá.'); this.name = 'AuthorizationError'; } }

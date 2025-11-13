# Site-de-aposta

## Endpoints de pagamentos (manual)

- `POST /api/deposit-request` (auth) -> solicita depósito
- `POST /api/withdraw-request` (auth) -> solicita saque
- `GET /admin/payment-requests` (admin) -> lista solicitações
- `POST /admin/payment-requests/:id/approve` (admin) -> aprova
- `POST /admin/payment-requests/:id/reject` (admin) -> rejeita

# U-9: Amplify plan and overages (Product Owner capture)

**Product Owner capture in the Amplify console, 2027-01-02 at about 09:20 UTC (10:20 local time, UTC+1).** This is read-only. The CLI has no plan, overage or billing field, so the console is the only source.

## Plan

- **Plan:** Basic. The Basic card of "Gerenciar plano" shows "Plano atual".
- **Overages ("Excedentes"): disabled.** The console text, verbatim: "Os extras estão desabilitados. Suas aplicações serão interrompidas quando você atingir 100% do limite de uso do seu plano."

## Usage in this cycle ("Uso neste ciclo")

| Meter | Used | Limit | Share |
| --- | --- | --- | --- |
| Active CPU | 230.8 vCPU-seconds | 18,000 vCPU-seconds | 1 % |
| Backend Capacity | 0.6 BCU-hours | 200 BCU-hours | 0 % |
| Backend Database Storage | 0 GB-months | 2 GB-months | 0 % |
| Compute Memory | 1,430.3 GB-seconds | 1,440,000 GB-seconds | 0 % |
| Data Transfer | 0 GB | 100 GB | 0 % |
| Requests | 414 | 1,000,000 | 0 % |

## The Basic card as shown

- Up to 25 apps and 2 environments per app.
- Up to 2 backends and 10 backend branches.
- 5 vCPU-hours and 400 GB-hours of memory.
- 200 BCU-hours and 2 GB of database storage.
- 100 GB of transfer and 1 million requests.

## Note on backend capacity

The console's 200 BCU-hours is the account total. The documentation gives 100 BCU-hours per backend on Basic, shared by all of its branches, and this app has one backend. Planning keeps 100 BCU-hours for preview and production together.

## Records

- The screenshots are not committed, because they show the account ID. No account ID is recorded here.
- Re-capture before submission (Task 15.3; design U-9).

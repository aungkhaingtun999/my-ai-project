# Copilot App — reviewed package

This branch stages the reviewed Copilot POS package and its Neon database target.

## Neon database
- Project: `copilot-app-db`
- Project ID: `withered-haze-48768142`
- Region: `aws-ap-southeast-1`
- PostgreSQL: 17
- Database: `copilot_app`
- Runtime role: `copilot_app_api`
- Owner role: `copilot_app_owner`

The runtime connection string and generated JWT secret are deliberately **not committed**. Store them as private environment variables in the hosting service. A local environment file was generated separately for the owner.

## Database baseline
The initial Cloud API schema is installed. It creates 11 public tables and tenant RLS policies on:
- menu_categories
- menu_items
- dining_tables
- orders
- order_items
- payments
- audit_events

RLS and FORCE RLS are enabled on all seven tenant-owned tables. Runtime role access was checked; a query without a tenant context returned zero visible menu rows.

## Package status
The reviewed ZIP is available in the ChatGPT conversation as `copilot_app_reviewed.zip`. This Git branch currently contains this deployment handover only; it does not claim that the full ZIP source has been expanded into this repository.

## Not production-ready
- Cloud API has not yet been deployed or connected to a hosting service.
- A platform owner must be bootstrapped once using a strong password (14+ characters); remove bootstrap secrets immediately afterwards.
- Review and test tenant isolation and the complete API workflow before real tenant data is entered.
- LAN SQLite POS and Cloud API do not currently synchronize with each other.
- Maker–Checker extension is preserved separately and is not integrated or migrated.

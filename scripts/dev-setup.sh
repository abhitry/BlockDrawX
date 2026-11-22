#!/bin/bash
set -e

echo "🚀 Setting up development environment..."

# Install dependencies
echo "📦 Installing dependencies..."
pnpm install

# Generate Prisma client
echo "🔧 Generating Prisma client..."
cd packages/db
pnpm run generate
cd ../..

# Apply pending migrations
echo "🗄️ Setting up database..."
cd packages/db
pnpm run migrate:prod
cd ../..

echo "✅ Development setup complete!"
echo "🎯 You can now run: pnpm dev"

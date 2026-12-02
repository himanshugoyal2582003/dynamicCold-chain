'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth, apiFetch } from '@/lib/auth';
import { useRouter } from 'next/navigation';
import DashboardLayout from '@/components/layout/DashboardLayout';
import { MetricCard, Spinner, ErrorAlert } from '@/components/ui/shared';
import {
  ArrowUpRight,
  Building2,
  ClipboardList,
  MapPin,
  Route,
  Shield,
  Truck,
  User,
} from 'lucide-react';

const NAV = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/tracking', label: 'Global Map' },
  { href: '/admin/trips', label: 'Trips' },
  { href: '/admin/owners', label: 'Owners' },
  { href: '/admin/trucks', label: 'Trucks' },
  { href: '/admin/insurance', label: 'LSTM Insurance' },
  { href: '/admin/mlops', label: 'ML Monitoring' },
  { href: '/admin/users', label: 'Drivers' },
  { href: '/admin/activity', label: 'Activity Log' },
];

const QUICK_LINKS = [
  { href: '/admin/tracking', label: 'Global Map', desc: 'Live fleet telemetry & GPS', Icon: MapPin },
  { href: '/admin/trips', label: 'Trips', desc: 'Dispatch & active routes', Icon: Route },
  { href: '/admin/owners', label: 'Owners', desc: 'Fleet operator accounts', Icon: Building2 },
  { href: '/admin/trucks', label: 'Trucks', desc: 'Vehicles & IoT sensors', Icon: Truck },
  { href: '/admin/insurance', label: 'LSTM Insurance', desc: 'Dynamic risk pricing', Icon: Shield },
  { href: '/admin/mlops', label: 'ML Monitoring', desc: 'Model versions, labels & telemetry health', Icon: ClipboardList },
  { href: '/admin/users', label: 'Drivers', desc: 'Driver assignments', Icon: User },
  { href: '/admin/activity', label: 'Activity Log', desc: 'Audit trail & events', Icon: ClipboardList },
];

export default function AdminDashboard() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [metrics, setMetrics] = useState<any>(null);
  const [metricsLoading, setMetricsLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!loading && (!user || user.role !== 'admin')) router.replace('/login');
  }, [user, loading, router]);

  useEffect(() => {
    if (user?.role === 'admin') {
      apiFetch('/api/admin/metrics')
        .then(setMetrics)
        .catch(e => setError(e.message))
        .finally(() => setMetricsLoading(false));
    }
  }, [user]);

  if (loading || !user) return null;

  return (
    <DashboardLayout navItems={NAV} title="Fleet Overview" roleLabel="Administrator">
      {error && <ErrorAlert message={error} />}

      {metricsLoading ? (
        <Spinner />
      ) : metrics ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricCard
              label="Total Owners"
              value={metrics.total_owners}
              icon={<Building2 className="w-5 h-5" strokeWidth={1.8} />}
              accent="var(--color-gold)"
            />
            <MetricCard
              label="Total Trucks"
              value={metrics.total_trucks}
              icon={<Truck className="w-5 h-5" strokeWidth={1.8} />}
              accent="var(--status-on-trip)"
            />
            <MetricCard
              label="Active Drivers"
              value={metrics.active_drivers}
              icon={<User className="w-5 h-5" strokeWidth={1.8} />}
              accent="var(--status-available)"
            />
            <MetricCard
              label="Trucks on Trip"
              value={metrics.trucks_on_trip}
              icon={<Route className="w-5 h-5" strokeWidth={1.8} />}
              accent="var(--status-maintenance)"
            />
          </div>

          <div className="card">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold tracking-tight" style={{ color: 'var(--color-ink)' }}>
                Quick Navigation
              </h2>
              <span className="text-xs uppercase tracking-wider" style={{ color: 'var(--color-slate)' }}>
                Operations
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {QUICK_LINKS.map(({ href, label, desc, Icon }) => (
                <Link
                  key={href}
                  href={href}
                  className="group flex items-start justify-between gap-3 p-4 rounded-lg border transition-colors hover:border-[var(--color-gold)]"
                  style={{ borderColor: 'var(--color-hairline)', background: 'var(--color-paper)' }}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className="w-9 h-9 rounded-md flex items-center justify-center flex-shrink-0"
                      style={{ background: 'var(--color-ivory)', color: 'var(--color-gold)' }}
                    >
                      <Icon className="w-4 h-4" strokeWidth={1.8} />
                    </div>
                    <div>
                      <p className="text-sm font-medium group-hover:text-[var(--color-gold)] transition-colors" style={{ color: 'var(--color-ink)' }}>
                        {label}
                      </p>
                      <p className="text-xs mt-0.5" style={{ color: 'var(--color-slate)' }}>
                        {desc}
                      </p>
                    </div>
                  </div>
                  <ArrowUpRight className="w-4 h-4 flex-shrink-0 opacity-40 group-hover:opacity-100 transition-opacity" style={{ color: 'var(--color-gold)' }} />
                </Link>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </DashboardLayout>
  );
}

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import * as Location from 'expo-location';
import { api, API_PRESETS, getApiBaseUrl, MobileUser, saveApiBaseUrl } from '../lib/api';
import { useSession } from '../lib/session';

type Tab = 'home' | 'fleet' | 'drivers' | 'trips' | 'more';
const palette = { ink: '#182420', muted: '#77827A', gold: '#C7A35E', paper: '#F6F7F5', white: '#FFFFFF', line: '#E4E8E3', green: '#2F7750', red: '#A44337' };
const tabsFor = (role: MobileUser['role']): Tab[] => role === 'admin' ? ['home', 'fleet', 'drivers', 'trips', 'more'] : role === 'owner' ? ['home', 'fleet', 'drivers', 'trips', 'more'] : ['home', 'trips', 'more'];

export default function HomeScreen() {
  const { user, token, logout, loading: authLoading } = useSession();
  const [tab, setTab] = useState<Tab>('home');
  const [data, setData] = useState<any>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [apiUrl, setApiUrl] = useState('');
  const [savingUrl, setSavingUrl] = useState(false);
  const [sharingLocation, setSharingLocation] = useState(false);
  const [locationSub, setLocationSub] = useState<Location.LocationSubscription | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const call = useCallback((path: string, options?: RequestInit) => {
    if (!token) throw new Error('Your session has expired. Sign in again.');
    return api(path, options, token);
  }, [token]);
  const load = useCallback(async (quiet = false) => {
    if (!user || !token) return;
    if (!quiet) setBusy(true);
    setError('');
    try {
      if (tab === 'home') {
        if (user.role === 'admin') {
          const [metrics, owners, trucks] = await Promise.all([call('/api/admin/metrics'), call('/api/admin/owners'), call('/api/admin/trucks')]);
          setData({ metrics, owners: listOf(owners), trucks: listOf(trucks) });
        } else if (user.role === 'owner') {
          const [trucks, drivers, trips] = await Promise.all([call('/api/owner/trucks'), call('/api/owner/drivers'), call('/api/trips')]);
          setData({ trucks: listOf(trucks), drivers: listOf(drivers), trips: listOf(trips?.trips ?? trips) });
        } else {
          const [myTruck, activeTrip, history, telemetry] = await Promise.all([
            call('/api/truck/my-truck'),
            call('/api/truck/assigned-trip'),
            call('/api/truck/trip-history'),
            user.truckId ? call('/api/truck/telemetry').catch(() => null) : Promise.resolve(null),
          ]);
          setData({ myTruck, activeTrip: activeTrip?.trip, history: listOf(history), telemetry });
        }
      } else if (tab === 'fleet') {
        if (user.role === 'admin') {
          const [trucks, owners, drivers] = await Promise.all([call('/api/admin/trucks'), call('/api/admin/owners'), call('/api/admin/users')]);
          setData({ trucks: listOf(trucks), owners: listOf(owners), drivers: listOf(drivers) });
        } else if (user.role === 'owner') {
          const [trucks, drivers] = await Promise.all([call('/api/owner/trucks'), call('/api/owner/drivers')]);
          setData({ trucks: listOf(trucks), drivers: listOf(drivers) });
        }
      } else if (tab === 'drivers') {
        const [drivers, owners, trucks] = await Promise.all([
          call(user.role === 'admin' ? '/api/admin/users' : '/api/owner/drivers'),
          user.role === 'admin' ? call('/api/admin/owners') : Promise.resolve([]),
          call(user.role === 'admin' ? '/api/admin/trucks' : '/api/owner/trucks'),
        ]);
        setData({ drivers: listOf(drivers), owners: listOf(owners), trucks: listOf(trucks) });
      } else if (tab === 'trips') {
        if (user.role === 'truckUser') {
          const [assigned, history, truck, telemetry] = await Promise.all([
            call('/api/truck/assigned-trip'), call('/api/truck/trip-history'), call('/api/truck/my-truck'),
            user.truckId ? call('/api/truck/telemetry').catch(() => null) : Promise.resolve(null),
          ]);
          setData({ activeTrip: assigned?.trip, history: listOf(history), truck: truck?.truck, telemetry });
        } else {
          const [trips, resources] = await Promise.all([call('/api/trips'), call('/api/trips/resources')]);
          setData({ trips: listOf(trips?.trips ?? trips), trucks: listOf(resources?.trucks), drivers: listOf(resources?.drivers) });
        }
      } else {
        setApiUrl(await getApiBaseUrl());
      }
    } catch (e: any) { setError(e?.message || 'Could not load this section.'); }
    finally { if (!quiet) setBusy(false); }
  }, [user, token, tab, call]);

  useEffect(() => { if (!authLoading && !user) router.replace('/login'); }, [authLoading, user]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => () => { locationSub?.remove(); }, [locationSub]);
  const title = useMemo(() => tabLabels[tab], [tab]);

  async function mutate(path: string, method: string, body?: any, successText = 'Saved successfully.') {
    setSaving(true); setError('');
    try {
      const result = await call(path, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      setDraft({});
      await load(true);
      Alert.alert('Done', successText);
      return result;
    } catch (e: any) { setError(e?.message || 'Could not complete that action.'); }
    finally { setSaving(false); }
  }

  async function startLocationSharing() {
    if (!user?.truckId) { Alert.alert('No truck assigned', 'Ask your fleet owner to assign a truck first.'); return; }
    const permission = await Location.requestForegroundPermissionsAsync();
    if (!permission.granted) { Alert.alert('Location permission needed', 'Allow location access while using ColdChain to share your trip location.'); return; }
    setSharingLocation(true);
    const subscription = await Location.watchPositionAsync({ accuracy: Location.Accuracy.Balanced, timeInterval: 15000, distanceInterval: 25 }, async position => {
      try {
        await call('/api/tracking/location', { method: 'POST', body: JSON.stringify({
          latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy_m: position.coords.accuracy ?? undefined,
          speed_kmh: position.coords.speed == null ? undefined : Math.max(0, position.coords.speed * 3.6),
          heading: position.coords.heading ?? undefined, timestamp: position.timestamp ? new Date(position.timestamp).toISOString() : new Date().toISOString(),
        }) });
      } catch (e: any) { setError(e?.message || 'Location update failed.'); }
    });
    setLocationSub(subscription);
  }
  function stopLocationSharing() { locationSub?.remove(); setLocationSub(null); setSharingLocation(false); }

  if (!user || authLoading) return <View style={styles.center}><ActivityIndicator color={palette.gold} /></View>;
  const tabs = tabsFor(user.role);
  const name = user.name.split(' ')[0];

  return <View style={styles.screen}>
    <View style={styles.header}>
      <View style={styles.headerBrand}>
        <Image source={require('../../assets/icon.png')} style={styles.headerLogo} />
        <View><Text style={styles.headerKicker}>COLDCHAIN · {roleLabel[user.role].toUpperCase()}</Text><Text style={styles.headerTitle}>{title}</Text></View>
      </View>
      <Pressable style={styles.avatar} onPress={() => setTab('more')}><Text style={styles.avatarText}>{name.slice(0, 1).toUpperCase()}</Text></Pressable>
    </View>
    {error ? <Pressable onPress={() => setError('')} style={styles.errorBanner}><Text style={styles.errorText}>{error}  ×</Text></Pressable> : null}
    <ScrollView style={styles.content} contentContainerStyle={styles.contentInner} refreshControl={<RefreshControl refreshing={busy} onRefresh={() => load()} tintColor={palette.gold} />}>
      {tab === 'home' && <HomeTab user={user} data={data} setTab={setTab} onRefresh={() => load()} />}
      {tab === 'fleet' && <FleetTab user={user} data={data} draft={draft} setDraft={setDraft} mutate={mutate} saving={saving} />}
      {tab === 'drivers' && <DriversTab user={user} data={data} draft={draft} setDraft={setDraft} mutate={mutate} saving={saving} />}
      {tab === 'trips' && <TripsTab user={user} data={data} draft={draft} setDraft={setDraft} mutate={mutate} saving={saving} tracking={sharingLocation} startTracking={startLocationSharing} stopTracking={stopLocationSharing} />}
      {tab === 'more' && <View>
        <Card><Text style={styles.sectionTitle}>Your account</Text><Text style={styles.personName}>{user.name}</Text><Text style={styles.muted}>{user.email}</Text><Badge label={roleLabel[user.role]} /></Card>
        <Card><Text style={styles.sectionTitle}>Backend connection</Text><Text style={styles.muted}>Switch between localhost and the live Render server, or enter a custom URL.</Text>
          <View style={styles.presetRow}>{API_PRESETS.map(preset => <Pressable key={preset.url} onPress={() => setApiUrl(preset.url)} style={[styles.presetChip, apiUrl === preset.url && styles.presetChipActive]}><Text style={[styles.presetText, apiUrl === preset.url && styles.presetTextActive]}>{preset.label}</Text></Pressable>)}</View>
          <TextInput style={styles.input} value={apiUrl} onChangeText={setApiUrl} autoCapitalize="none" placeholder="https://dynamiccold-chain.onrender.com" /><Action disabled={savingUrl} label={savingUrl ? 'Saving…' : 'Save API address'} onPress={async () => { setSavingUrl(true); try { await saveApiBaseUrl(apiUrl); Alert.alert('Saved', 'Backend address updated.'); await load(true); } catch (e: any) { Alert.alert('Invalid address', e.message); } finally { setSavingUrl(false); } }} /></Card>
        <Card><Text style={styles.sectionTitle}>Location sharing</Text><Text style={styles.muted}>Driver location is shared only while this app is open and sharing is enabled.</Text><Text style={styles.muted}>Sharing is {sharingLocation ? 'on' : 'off'}.</Text></Card>
        <Action danger label="Sign out" onPress={async () => { stopLocationSharing(); await logout(); router.replace('/login'); }} />
        <Text style={styles.version}>ColdChain Mobile · Expo</Text>
      </View>}
    </ScrollView>
    <View style={styles.tabBar}>{tabs.map(item => <Pressable key={item} onPress={() => setTab(item)} style={styles.tabButton}><Text style={[styles.tabIcon, tab === item && styles.tabActive]}>{tabIcons[item]}</Text><Text style={[styles.tabLabel, tab === item && styles.tabActive]}>{tabLabels[item]}</Text></Pressable>)}</View>
  </View>;
}

function listOf(value: any): any[] { if (Array.isArray(value)) return value; if (Array.isArray(value?.trips)) return value.trips; if (Array.isArray(value?.data)) return value.data; return []; }
function HomeTab({ user, data, setTab, onRefresh }: any) {
  if (user.role === 'admin') return <View>
    <Text style={styles.greeting}>Good day, {user.name.split(' ')[0]}</Text><Text style={styles.muted}>Here’s your platform at a glance.</Text>
    <View style={styles.statGrid}><Stat value={data.metrics?.total_owners ?? '—'} label="Fleet owners" /><Stat value={data.metrics?.total_trucks ?? '—'} label="Active trucks" /><Stat value={data.metrics?.active_drivers ?? '—'} label="Drivers" /><Stat value={data.metrics?.trucks_on_trip ?? '—'} label="On trip" /></View>
    <Card><Text style={styles.sectionTitle}>Recent fleet owners</Text>{data.owners?.slice(0, 5).map((item: any) => <Row key={item.id} title={item.name} detail={item.email} right={String(item.truck_count ?? 0) + ' trucks'} />)}{!data.owners?.length && <Empty text="No owners have registered yet." />}</Card>
    <Action label="Manage fleet" onPress={() => setTab('fleet')} />
  </View>;
  if (user.role === 'owner') return <View>
    <Text style={styles.greeting}>Good day, {user.name.split(' ')[0]}</Text><Text style={styles.muted}>Here’s your fleet today.</Text>
    <View style={styles.statGrid}><Stat value={data.trucks?.length ?? 0} label="My trucks" /><Stat value={data.drivers?.length ?? 0} label="Drivers" /><Stat value={data.trips?.filter((x: any) => x.status === 'IN_PROGRESS').length ?? 0} label="On trip" /><Stat value={data.trips?.filter((x: any) => x.status === 'ASSIGNED').length ?? 0} label="Assigned" /></View>
    <Card><Text style={styles.sectionTitle}>Your trucks</Text>{data.trucks?.slice(0, 5).map((truck: any) => <Row key={truck.id} title={truck.plate_number} detail={truck.type || 'Refrigerated truck'} right={truck.status || 'available'} />)}{!data.trucks?.length && <Empty text="Add your first truck from Fleet." />}</Card>
    <Action label="View fleet and drivers" onPress={() => setTab('fleet')} />
  </View>;
  const truck = data.myTruck?.truck;
  return <View>
    <Text style={styles.greeting}>Hello, {user.name.split(' ')[0]}</Text><Text style={styles.muted}>Your driver control panel.</Text>
    <Card><Text style={styles.sectionTitle}>Assigned truck</Text>{truck ? <><Text style={styles.bigValue}>{truck.plate_number}</Text><Text style={styles.muted}>{truck.type} · {truck.status}</Text><Row title="Target temperature" detail="Cold-chain setpoint" right={(truck.target_temp_c ?? '—') + '°C'} />{data.telemetry?.latest ? <><Row title={data.telemetry.isIotConnected ? 'Live sensor temp' : 'Simulated temp'} detail={`Humidity ${data.telemetry.latest.humidity ?? '—'}% · Door ${data.telemetry.latest.door_open ? 'OPEN' : 'Closed'}`} right={`${data.telemetry.latest.temperature ?? '—'}°C`} /><Row title="AI spoilage risk" detail={data.telemetry.latest.route_recommendation || 'Monitoring'} right={`${data.telemetry.latest.spoilage_risk_level || 'LOW'} (${data.telemetry.latest.shelf_life_remaining_hours ?? '—'}h RSL)`} /></> : null}</> : <Empty text="No truck is assigned yet. Your fleet owner will assign one." />}</Card>
    <TripCard trip={data.activeTrip} />
    <Action label="Open driver controls" onPress={() => setTab('trips')} />
    <Action secondary label="Refresh status" onPress={onRefresh} />
  </View>;
}
function FleetTab({ user, data, draft, setDraft, mutate, saving }: any) {
  if (user.role === 'truckUser') return <Card><Empty text="Fleet management is available to admins and fleet owners." /></Card>;
  const trucks = data.trucks || [];
  return <View>
    {user.role === 'admin' && <Card><Text style={styles.sectionTitle}>Register fleet owner</Text><Field label="Owner name" value={draft.ownerName || ''} onChangeText={(v: string) => setDraft({ ...draft, ownerName: v })} /><Field label="Email" value={draft.ownerEmail || ''} onChangeText={(v: string) => setDraft({ ...draft, ownerEmail: v })} /><Field label="Temporary password" value={draft.ownerPassword || ''} onChangeText={(v: string) => setDraft({ ...draft, ownerPassword: v })} secureTextEntry /><Action disabled={saving} label="Create owner" onPress={() => mutate('/api/admin/owners', 'POST', { name: draft.ownerName, email: draft.ownerEmail, password: draft.ownerPassword }, 'Owner account created.')} /></Card>}
    <Card><Text style={styles.sectionTitle}>Add truck</Text>{user.role === 'admin' && <SelectField label="Fleet owner" options={data.owners || []} value={draft.owner_id} onChange={(v: string) => setDraft({ ...draft, owner_id: v })} display={(x: any) => x.name} />}
      <Field label="License plate" value={draft.plate_number || ''} onChangeText={(v: string) => setDraft({ ...draft, plate_number: v.toUpperCase() })} placeholder="DL 01 AB 1234" />
      <Field label="Truck type" value={draft.type || ''} onChangeText={(v: string) => setDraft({ ...draft, type: v })} placeholder="Refrigerated truck" />
      <Field label="Capacity (tons)" value={draft.capacity_tons || ''} onChangeText={(v: string) => setDraft({ ...draft, capacity_tons: v })} keyboardType="decimal-pad" />
      <Action disabled={saving} label="Add truck" onPress={() => mutate(user.role === 'admin' ? '/api/admin/trucks' : '/api/owner/trucks', 'POST', { ...(user.role === 'admin' ? { owner_id: draft.owner_id } : {}), plate_number: draft.plate_number, type: draft.type || 'Refrigerated Semi 10T', capacity_tons: Number(draft.capacity_tons), target_temp_c: 4 })} />
    </Card>
    <Card><Text style={styles.sectionTitle}>Assign driver to truck</Text>
      <SelectField label="Truck" options={trucks} value={draft.assignTruck} onChange={(v: string) => setDraft({ ...draft, assignTruck: v })} display={(x: any) => x.plate_number} />
      <SelectField label="Driver" options={data.drivers || []} value={draft.assignDriver} onChange={(v: string) => setDraft({ ...draft, assignDriver: v })} display={(x: any) => x.name + (x.truck_plate || x.plate_number ? ' · ' + (x.truck_plate || x.plate_number) : '')} />
      <Action disabled={saving} label="Assign driver" onPress={() => mutate(user.role === 'admin' ? '/api/admin/trucks/' + draft.assignTruck + '/assign-driver' : '/api/owner/trucks/' + draft.assignTruck + '/assign-driver', 'POST', { driverId: draft.assignDriver }, 'Driver assigned and notified.')} />
    </Card>
    <Card><Text style={styles.sectionTitle}>Fleet trucks · {trucks.length}</Text>{trucks.map((truck: any) => <View key={truck.id} style={styles.listItem}><View style={styles.flex}><Text style={styles.rowTitle}>{truck.plate_number}</Text><Text style={styles.mutedSmall}>{truck.owner_name || truck.type} · {truck.type}</Text></View><Badge label={truck.status || 'available'} /></View>)}{!trucks.length && <Empty text="No trucks to show." />}</Card>
  </View>;
}
function DriversTab({ user, data, draft, setDraft, mutate, saving }: any) {
  if (user.role === 'truckUser') return <Card><Empty text="Driver accounts are managed by your fleet owner." /></Card>;
  const drivers = data.drivers || [];
  const path = user.role === 'admin' ? '/api/admin/users' : '/api/owner/drivers';
  return <View>
    <Card><Text style={styles.sectionTitle}>Provision driver</Text><Field label="Driver name" value={draft.driverName || ''} onChangeText={(v: string) => setDraft({ ...draft, driverName: v })} />
      <Field label="Driver email" value={draft.driverEmail || ''} onChangeText={(v: string) => setDraft({ ...draft, driverEmail: v })} autoCapitalize="none" keyboardType="email-address" />
      <Field label="Initial password" value={draft.driverPassword || ''} onChangeText={(v: string) => setDraft({ ...draft, driverPassword: v })} secureTextEntry />
      {user.role === 'admin' && <SelectField label="Fleet owner" options={data.owners || []} value={draft.owner_id} onChange={(v: string) => setDraft({ ...draft, owner_id: v })} display={(x: any) => x.name} />}
      <Action disabled={saving} label="Create driver" onPress={() => mutate(path, 'POST', user.role === 'admin' ? { name: draft.driverName, email: draft.driverEmail, password: draft.driverPassword, owner_id: draft.owner_id } : { name: draft.driverName, email: draft.driverEmail, password: draft.driverPassword || undefined }, 'Driver account created.')} /></Card>
    <Card><Text style={styles.sectionTitle}>Drivers · {drivers.length}</Text>{drivers.map((driver: any) => <Row key={driver.id} title={driver.name} detail={driver.email} right={driver.truck_plate || 'Unassigned'} />)}{!drivers.length && <Empty text="No drivers in this fleet yet." />}</Card>
  </View>;
}
function TripsTab({ user, data, draft, setDraft, mutate, saving, tracking, startTracking, stopTracking }: any) {
  const driver = user.role === 'truckUser';
  const trip = data.activeTrip?.trip || data.activeTrip;
  return <View>
    {driver ? <>
      <Card><Text style={styles.sectionTitle}>Current shipment</Text><TripCard trip={trip} />
        {trip?.status === 'IN_PROGRESS' ? <Action danger label="Complete trip" onPress={() => Alert.alert('Complete trip?', 'Confirm that this shipment has been delivered.', [{ text: 'Keep going', style: 'cancel' }, { text: 'Complete', onPress: () => { mutate('/api/truck/trips/' + trip.id + '/complete', 'PATCH', undefined, 'Trip completed.').then(() => stopTracking()); } }])} /> : trip?.status === 'ASSIGNED' ? <Action label="Start trip" onPress={() => mutate('/api/truck/start-trip', 'POST', undefined, 'Trip started.').then(() => { if (!tracking) startTracking(); })} /> : <>
          <Empty text="No shipment assigned. Assign one below or wait for your fleet owner." />
          <Field label="Origin city" value={draft.origin || ''} onChangeText={(v: string) => setDraft({ ...draft, origin: v })} placeholder="e.g. Mathura" />
          <Field label="Destination city" value={draft.destination || ''} onChangeText={(v: string) => setDraft({ ...draft, destination: v })} placeholder="e.g. Delhi" />
          <Field label="Cargo type" value={draft.cargo_type || ''} onChangeText={(v: string) => setDraft({ ...draft, cargo_type: v })} placeholder="Dairy, Vaccines, Produce…" />
          <Action disabled={saving} label="Assign trip" onPress={() => mutate('/api/truck/assign-trip', 'POST', { origin: draft.origin, destination: draft.destination, cargo_type: draft.cargo_type || 'Cold Cargo' }, 'Trip assigned! Tap Start trip when ready.')} />
        </>}
        {trip?.status === 'IN_PROGRESS' && <Action secondary label={tracking ? 'Stop location sharing' : 'Share live location'} onPress={tracking ? stopTracking : startTracking} />}
      </Card>
      {data.telemetry?.latest && <Card><Text style={styles.sectionTitle}>Live Cargo & AI Telemetry</Text>
        <Row title={data.telemetry.isIotConnected ? 'Live sensor temperature' : 'Simulated temperature'} detail={`Target: ${data.truck?.target_temp_c ?? data.telemetry.latest.target_temp ?? '—'}°C`} right={`${data.telemetry.latest.temperature ?? '—'}°C`} />
        <Row title="Humidity & Cargo door" detail={data.telemetry.latest.door_open ? 'Door OPEN' : 'Door Closed'} right={`${data.telemetry.latest.humidity ?? '—'}%`} />
        <Row title="AI Spoilage Risk" detail={data.telemetry.latest.route_recommendation || 'Route optimal'} right={`${data.telemetry.latest.spoilage_risk_level || 'LOW'} (${data.telemetry.latest.shelf_life_remaining_hours ?? '—'}h)`} />
      </Card>}
      <Card><Text style={styles.sectionTitle}>Set target temperature (°C)</Text><Field label="Target temp (-30 to 25°C)" value={draft.targetTemp ?? (data.truck?.target_temp_c != null ? String(data.truck.target_temp_c) : '')} onChangeText={(v: string) => setDraft({ ...draft, targetTemp: v })} keyboardType="numbers-and-punctuation" /><Action disabled={saving} label="Update target temperature" onPress={() => mutate('/api/truck/target-temp', 'PATCH', { targetTempC: Number(draft.targetTemp) }, 'Target temperature updated.')} /></Card>
      <Card><Text style={styles.sectionTitle}>Report a truck issue</Text><Field label="Describe the issue" value={draft.issue || ''} onChangeText={(v: string) => setDraft({ ...draft, issue: v })} multiline /><Action disabled={saving} label="Send issue report" onPress={() => mutate('/api/truck/report-issue', 'POST', { description: draft.issue }, 'Issue report sent to your fleet owner.')} /></Card>
      <Card><Text style={styles.sectionTitle}>Recent trips</Text>{(data.history || []).slice(0, 10).map((item: any) => <Row key={item.id} title={item.origin + ' → ' + item.destination} detail={item.plate_number || ''} right={item.status} />)}</Card>
    </> : <>
      <Card><Text style={styles.sectionTitle}>Assign a shipment</Text>
        <SelectField label="Truck" options={data.trucks || []} value={draft.truck_id} onChange={(v: string) => { const truck = data.trucks?.find((x: any) => x.id === v); setDraft({ ...draft, truck_id: v, user_id: truck?.driver_id || '' }); }} display={(x: any) => x.plate_number + (x.owner_name ? ' · ' + x.owner_name : '')} />
        <SelectField label="Driver" options={data.drivers || []} value={draft.user_id} onChange={(v: string) => setDraft({ ...draft, user_id: v })} display={(x: any) => x.name + (x.plate_number ? ' · ' + x.plate_number : '')} />
        <Field label="Origin" value={draft.origin || ''} onChangeText={(v: string) => setDraft({ ...draft, origin: v })} />
        <Field label="Destination" value={draft.destination || ''} onChangeText={(v: string) => setDraft({ ...draft, destination: v })} />
        <Field label="Cargo type" value={draft.cargo_type || ''} onChangeText={(v: string) => setDraft({ ...draft, cargo_type: v })} placeholder="Dairy, produce, medicine…" />
        <Field label="Notes (optional)" value={draft.notes || ''} onChangeText={(v: string) => setDraft({ ...draft, notes: v })} multiline />
        <Action disabled={saving} label="Assign trip" onPress={() => mutate('/api/trips', 'POST', { truck_id: draft.truck_id, user_id: draft.user_id, origin: draft.origin, destination: draft.destination, cargo_type: draft.cargo_type, notes: draft.notes || undefined }, 'Trip assigned and driver notified.')} />
      </Card>
      <Card><Text style={styles.sectionTitle}>Trip history</Text>{(data.trips || []).map((item: any) => <Row key={item.id} title={item.origin + ' → ' + item.destination} detail={item.plate_number + (item.driver_name ? ' · ' + item.driver_name : '')} right={item.status} />)}{!data.trips?.length && <Empty text="No trips to show." />}</Card>
    </>}
  </View>;
}

function TripCard({ trip }: { trip: any }) { return trip ? <View style={styles.tripBox}><Badge label={trip.status} /><Text style={styles.route}>{trip.origin}  →  {trip.destination}</Text><Text style={styles.muted}>{trip.cargo_type} · {trip.plate_number || 'Assigned truck'}</Text></View> : null; }
function Card({ children }: { children: React.ReactNode }) { return <View style={styles.card}>{children}</View>; }
function Stat({ value, label }: { value: any; label: string }) { return <View style={styles.stat}><Text style={styles.statValue}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>; }
function Badge({ label }: { label: string }) { return <View style={styles.badge}><Text style={styles.badgeText}>{String(label || '').replaceAll('_', ' ')}</Text></View>; }
function Row({ title, detail, right }: { title: string; detail?: string; right?: string }) { return <View style={styles.listItem}><View style={styles.flex}><Text style={styles.rowTitle}>{title}</Text>{detail ? <Text style={styles.mutedSmall}>{detail}</Text> : null}</View>{right ? <Text style={styles.rowRight}>{right}</Text> : null}</View>; }
function Empty({ text }: { text: string }) { return <Text style={styles.empty}>{text}</Text>; }
function Field({ label, ...props }: any) { return <View style={styles.fieldWrap}><Text style={styles.fieldLabel}>{label}</Text><TextInput placeholderTextColor="#A0A8A1" {...props} style={[styles.input, props.multiline && styles.multiline]} /></View>; }
function SelectField({ label, options, value, onChange, display }: any) {
  const current = options.find((item: any) => item.id === value);
  function next() { if (!options.length) return; const index = options.findIndex((item: any) => item.id === value); onChange(options[(index + 1) % options.length].id); }
  return <View style={styles.fieldWrap}><Text style={styles.fieldLabel}>{label.toUpperCase()}</Text><Pressable style={styles.input} onPress={next}><Text style={current ? styles.selectText : styles.placeholder}>{current ? display(current) : options.length ? 'Tap to choose' : 'No available options'}</Text><Text style={styles.selectHint}>CHANGE</Text></Pressable></View>;
}
function Action({ label, onPress, secondary, danger, disabled }: any) { return <Pressable disabled={disabled} onPress={onPress} style={[styles.action, secondary && styles.actionSecondary, danger && styles.actionDanger, disabled && { opacity: 0.55 }]}><Text style={[styles.actionText, secondary && styles.actionTextSecondary, danger && styles.actionTextDanger]}>{label}</Text></Pressable>; }
const roleLabel: Record<MobileUser['role'], string> = { admin: 'Administrator', owner: 'Fleet owner', truckUser: 'Driver' };
const tabLabels: Record<Tab, string> = { home: 'Overview', fleet: 'Fleet', drivers: 'Drivers', trips: 'Trips', more: 'Account' };
const tabIcons: Record<Tab, string> = { home: '⌂', fleet: '▤', drivers: '♙', trips: '⇢', more: '•••' };
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.paper }, center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: { paddingHorizontal: 21, paddingTop: 58, paddingBottom: 14, backgroundColor: palette.paper, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, headerBrand: { flexDirection: 'row', alignItems: 'center', gap: 12 }, headerLogo: { width: 36, height: 36, borderRadius: 10 }, headerKicker: { color: '#78857B', fontWeight: '800', letterSpacing: 1.4, fontSize: 9 }, headerTitle: { color: palette.ink, fontSize: 25, fontWeight: '800', marginTop: 2 }, avatar: { width: 41, height: 41, borderRadius: 14, backgroundColor: palette.ink, alignItems: 'center', justifyContent: 'center' }, avatarText: { color: palette.gold, fontSize: 17, fontWeight: '800' },
  content: { flex: 1 }, contentInner: { paddingHorizontal: 17, paddingBottom: 24 }, errorBanner: { marginHorizontal: 16, marginBottom: 8, backgroundColor: '#FBE9E6', padding: 11, borderRadius: 10 }, errorText: { color: palette.red, fontSize: 12 },
  greeting: { fontSize: 23, color: palette.ink, fontWeight: '800', marginTop: 8 }, muted: { color: palette.muted, fontSize: 13, lineHeight: 19, marginTop: 5 }, mutedSmall: { color: palette.muted, fontSize: 11, marginTop: 4 }, statGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginVertical: 17 }, stat: { width: '48%', flexGrow: 1, minHeight: 86, borderRadius: 14, backgroundColor: palette.white, borderColor: palette.line, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 15 }, statValue: { color: palette.ink, fontSize: 25, fontWeight: '800' }, statLabel: { color: palette.muted, fontSize: 11, marginTop: 4 },
  card: { backgroundColor: palette.white, borderWidth: 1, borderColor: palette.line, borderRadius: 16, padding: 16, marginTop: 13 }, sectionTitle: { color: palette.ink, fontSize: 15, fontWeight: '800', marginBottom: 10 }, personName: { fontSize: 19, fontWeight: '800', color: palette.ink, marginTop: 5 }, bigValue: { color: palette.ink, fontSize: 24, fontWeight: '900', marginTop: 4 }, badge: { backgroundColor: '#EEF2E8', borderRadius: 99, paddingHorizontal: 9, paddingVertical: 5, alignSelf: 'flex-start', marginTop: 8 }, badgeText: { color: '#47634E', fontWeight: '800', fontSize: 9, textTransform: 'uppercase', letterSpacing: 0.4 },
  listItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 11, borderTopWidth: 1, borderTopColor: '#EEF0ED' }, flex: { flex: 1 }, rowTitle: { color: palette.ink, fontSize: 13, fontWeight: '700' }, rowRight: { color: palette.green, fontSize: 11, fontWeight: '700', marginLeft: 8, maxWidth: '40%', textAlign: 'right' }, empty: { color: palette.muted, fontSize: 12, lineHeight: 18, paddingVertical: 12 }, tripBox: { backgroundColor: '#F7F8F5', borderRadius: 12, padding: 13, marginTop: 4 }, route: { fontSize: 18, lineHeight: 25, color: palette.ink, fontWeight: '800', marginTop: 8 },
  fieldWrap: { marginTop: 12 }, fieldLabel: { color: palette.muted, fontSize: 9, letterSpacing: 1.1, fontWeight: '800', marginBottom: 6 }, input: { minHeight: 45, borderWidth: 1, borderColor: palette.line, backgroundColor: '#FBFCFA', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, color: palette.ink, fontSize: 13 }, multiline: { minHeight: 76, textAlignVertical: 'top' }, selectText: { color: palette.ink, fontSize: 13, paddingRight: 50 }, placeholder: { color: '#9AA19C', fontSize: 13 }, selectHint: { position: 'absolute', right: 12, top: 14, color: palette.green, fontWeight: '900', fontSize: 8, letterSpacing: 0.7 },
  action: { backgroundColor: palette.ink, borderRadius: 11, paddingVertical: 13, alignItems: 'center', marginTop: 12 }, actionText: { color: '#fff', fontSize: 12, fontWeight: '800' }, actionSecondary: { backgroundColor: '#EEF2E8' }, actionTextSecondary: { color: palette.ink }, actionDanger: { backgroundColor: '#FBE9E6' }, actionTextDanger: { color: palette.red },
  tabBar: { flexDirection: 'row', backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: palette.line, paddingBottom: 19, paddingTop: 8 }, tabButton: { flex: 1, alignItems: 'center', paddingVertical: 3 }, tabIcon: { fontSize: 18, color: '#9AA19C', fontWeight: '800' }, tabLabel: { color: '#8C968E', fontSize: 9, marginTop: 2 }, tabActive: { color: palette.ink, fontWeight: '900' }, version: { textAlign: 'center', color: '#A1AAA3', fontSize: 10, marginTop: 22 },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10, marginBottom: 10 }, presetChip: { borderWidth: 1, borderColor: palette.line, backgroundColor: '#FBFCFA', borderRadius: 99, paddingHorizontal: 11, paddingVertical: 6 }, presetChipActive: { backgroundColor: palette.ink, borderColor: palette.ink }, presetText: { fontSize: 11, fontWeight: '700', color: palette.muted }, presetTextActive: { color: '#fff' },
});

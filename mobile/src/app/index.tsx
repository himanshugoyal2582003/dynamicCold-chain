import React, { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router } from 'expo-router';
import { useSession } from '../lib/session';

export default function Index() {
  const { user, loading } = useSession();
  useEffect(() => { if (!loading) router.replace(user ? '/home' : '/login'); }, [loading, user]);
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color="#B88A45" /></View>;
}

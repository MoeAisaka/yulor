import { Redirect } from 'expo-router';

/** The dashboard moved to a page of its own; old links and bookmarks still arrive. */
export default function RetiredUsageRoute() { return <Redirect href="/usage" />; }

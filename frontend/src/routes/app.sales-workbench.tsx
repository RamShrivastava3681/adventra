import { createFileRoute, useNavigate } from '@tanstack/react-router'

export const Route = createFileRoute('/app/sales-workbench')({
  component: RouteComponent,
})

function RouteComponent() {
  return <div>Hello "/app/sales-workbench"!</div>
}

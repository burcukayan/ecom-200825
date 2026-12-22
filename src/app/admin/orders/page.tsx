import Link from "next/link";
import { isObjectId } from "@/lib/validation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getAdminOrders, type OrderStatus } from "@/lib/orders";
import { formatPrice } from "@/types/currency";
import {
  CardMeta,
  EmphasizedText,
  Heading,
  PageDescription,
} from "@/components/ui/typography";
import { OrderStatusButton } from "./order-status-button";
import { requireAdmin } from "@/lib/auth0";

export const metadata = {
  title: "Orders",
};

const STATUS_LABEL: Record<OrderStatus, string> = {
  PENDING: "Pending",
  PAID: "Paid",
  SHIPPING: "Shipping",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

const STATUS_VARIANT: Record<
  OrderStatus,
  "default" | "secondary" | "destructive" | "outline"
> = {
  PENDING: "outline",
  PAID: "default",
  SHIPPING: "secondary",
  COMPLETED: "secondary",
  CANCELLED: "destructive",
};

const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/Istanbul",
});

type AdminOrdersPageProps = {
  searchParams: Promise<{ cursor?: string | string[] }>;
};

export default async function AdminOrdersPage({
  searchParams,
}: AdminOrdersPageProps) {
  await requireAdmin();

  const { cursor: rawCursor } = await searchParams;
  const cursor =
    typeof rawCursor === "string" && isObjectId(rawCursor)
      ? rawCursor
      : undefined;

  const { orders, nextCursor } = await getAdminOrders(cursor);

  return (
    <main className="space-y-6 p-6">
      <div className="space-y-1">
        <Heading>Orders</Heading>
        <PageDescription>View and manage customer orders.</PageDescription>
      </div>

      {orders.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{cursor ? "No more orders" : "No orders yet"}</CardTitle>
            <CardDescription>
              {cursor
                ? "There are no orders on this page."
                : "Orders will appear here after a successful checkout."}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Items</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((order) => (
                <TableRow key={order.id}>
                  <TableCell className="font-mono text-xs">
                    #{order.id.slice(-8).toUpperCase()}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {dateFormatter.format(new Date(order.createdAt))}
                  </TableCell>
                  <TableCell>
                    <EmphasizedText>{order.user.name ?? "—"}</EmphasizedText>
                    <CardMeta className="text-xs">{order.user.email}</CardMeta>
                  </TableCell>
                  <TableCell>
                    <ul className="space-y-0.5 text-sm">
                      {order.orderItems.map((item) => (
                        <li key={item.id}>
                          {item.quantity} × {item.name}
                        </li>
                      ))}
                    </ul>
                  </TableCell>
                  <TableCell className="text-right font-medium">
                    {formatPrice(order.totalCents, order.currency)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[order.status]}>
                      {STATUS_LABEL[order.status]}
                    </Badge>
                    {order.trackingNumber ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {order.carrier} ·{" "}
                        <span className="font-mono">
                          {order.trackingNumber}
                        </span>
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    <OrderStatusButton
                      orderId={order.id}
                      currentStatus={order.status}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {cursor || nextCursor ? (
        <nav
          aria-label="Orders pagination"
          className="flex items-center justify-between gap-2"
        >
          {cursor ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/orders">First page</Link>
            </Button>
          ) : (
            <span />
          )}
          {nextCursor ? (
            <Button asChild variant="outline" size="sm">
              <Link href={`/admin/orders?cursor=${nextCursor}`}>Next page</Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </main>
  );
}

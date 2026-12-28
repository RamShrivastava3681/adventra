import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui";
import api from "@/lib/api-client";

export interface FlipkartStockItem {
  sku: string;
  title: string;
  availableStock: number;
  locations?: { id: string; status: string; inventory: number }[];
}

/** Set the stock of one SKU on Flipkart. Changes the live listing. */
export function FlipkartStockDialog({ item, onClose }: { item: FlipkartStockItem; onClose: () => void }) {
  const queryClient = useQueryClient();
  const locations = item.locations ?? [];
  const [locationId, setLocationId] = useState(locations.length === 1 ? locations[0].id : "");
  const [value, setValue] = useState("");
  const current = locations.find((loc) => loc.id === locationId)?.inventory ?? item.availableStock;
  const valid = /^\d{1,5}$/.test(value) && Boolean(locationId);

  const save = useMutation({
    mutationFn: () => api.flipkartInventory.updateStock({ sku: item.sku, locationId, quantity: Number(value) }),
    onSuccess: (res: any) => {
      toast.success(`${item.sku}: Flipkart stock changed from ${res.previous} to ${res.quantity}`);
      if (res.warning) toast.warning(`Flipkart says: ${res.warning}`);
      queryClient.invalidateQueries({ queryKey: ["flipkart-inventory"] });
      queryClient.invalidateQueries({ queryKey: ["flipkart-listings"] });
      onClose();
    },
    onError: (err: any) => toast.error(err.message || "Could not update the stock on Flipkart"),
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Update Flipkart stock</DialogTitle>
          <DialogDescription>This changes the live listing on Flipkart straight away.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (valid && !save.isPending) save.mutate(); }}>
          <div className="text-sm">
            <p className="font-medium text-slate-900 dark:text-slate-100">{item.title}</p>
            <p className="font-mono text-xs text-slate-500 break-all">{item.sku}</p>
          </div>
          {locations.length > 1 && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium" htmlFor="fk-stock-location">Flipkart location</label>
              <Select value={locationId} onValueChange={setLocationId}>
                <SelectTrigger id="fk-stock-location"><SelectValue placeholder="Choose a location" /></SelectTrigger>
                <SelectContent>
                  {locations.map((loc) => <SelectItem key={loc.id} value={loc.id}>{loc.id} ({loc.inventory} in stock)</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <label className="text-xs font-medium" htmlFor="fk-stock-quantity">New stock (at last sync: {current})</label>
            <Input id="fk-stock-quantity" inputMode="numeric" autoFocus value={value} maxLength={5} placeholder="Total units available to sell"
              onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} />
            {value !== "" && Number(value) === 0 && <p className="text-xs text-amber-700 dark:text-amber-400">With 0, the product shows as out of stock on Flipkart.</p>}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
            <Button type="submit" disabled={!valid || save.isPending}>
              {save.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Update on Flipkart
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

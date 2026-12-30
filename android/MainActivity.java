package kr.oww.workout;
import android.app.*;
import android.os.Bundle;
import android.content.Intent;
import android.net.Uri;
import android.webkit.*;
import android.widget.*;
import android.view.*;
import java.io.*;
public class MainActivity extends Activity {
 WebView web;
 AppUpdater updater;
 ValueCallback<Uri[]> pending;
 static final String HOME="https://offline.invalid/";
 static final String GROUP_URL="https://ounwan-workout.prism9411.workers.dev/";
 String pendingPage="home";
 public void onCreate(Bundle state){
  super.onCreate(state);
  int background=android.graphics.Color.parseColor("#121210");
  getWindow().setStatusBarColor(background);
  getWindow().setNavigationBarColor(background);
  getWindow().getDecorView().setSystemUiVisibility(0);
  updater=new AppUpdater(this);
  LinearLayout root=new LinearLayout(this);root.setOrientation(1);root.setBackgroundColor(background);
  root.setOnApplyWindowInsetsListener((v,i)->{v.setPadding(i.getSystemWindowInsetLeft(),i.getSystemWindowInsetTop(),i.getSystemWindowInsetRight(),i.getSystemWindowInsetBottom());return i.consumeSystemWindowInsets();});
  web=new WebView(this);web.setBackgroundColor(background);root.addView(web,new LinearLayout.LayoutParams(-1,0,1));
  WebSettings s=web.getSettings();s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);s.setAllowFileAccess(false);s.setAllowContentAccess(true);
  web.setWebViewClient(new WebViewClient(){
   public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest request){
    if(!request.isForMainFrame())return true;
    Uri url=request.getUrl();
    if("https".equals(url.getScheme())&&"ounwan-workout.prism9411.workers.dev".equals(url.getHost())&&"/privacy".equals(url.getPath())){startActivity(new Intent(Intent.ACTION_VIEW,url));return true;}
    if("ounwan".equals(url.getScheme())&&(GROUP_URL.equals(w.getUrl())||HOME.equals(w.getUrl()))){
     if("update".equals(url.getHost()))updater.check(true);
     else if("google".equals(url.getHost())){
      String target=url.getQueryParameter("url");
      Uri login=target==null?null:Uri.parse(target);
      if(login!=null&&"https".equals(login.getScheme())&&"accounts.google.com".equals(login.getHost())&&"/o/oauth2/v2/auth".equals(login.getPath())){
       try{startActivity(new Intent(Intent.ACTION_VIEW,login));}catch(Exception error){Toast.makeText(MainActivity.this,"브라우저 실행 실패",Toast.LENGTH_SHORT).show();}
      }
     }
     else if("personal".equals(url.getHost()))web.loadUrl(HOME);
     else if("copy".equals(url.getHost())&&GROUP_URL.equals(w.getUrl())){
      String code=url.getLastPathSegment();
      if(code!=null&&code.matches("[0-9]{6}")){
       android.content.ClipboardManager clipboard=(android.content.ClipboardManager)getSystemService(CLIPBOARD_SERVICE);
       clipboard.setPrimaryClip(android.content.ClipData.newPlainText("TVA-Fit 초대 코드",code));
       Toast.makeText(MainActivity.this,"초대 코드 복사 완료",Toast.LENGTH_SHORT).show();
      }
     }
     else if("navigate".equals(url.getHost())){
      String screen=url.getLastPathSegment();
      if("home".equals(screen)||"group".equals(screen)||"feed".equals(screen)||"review".equals(screen)||"calendar".equals(screen)||"profile".equals(screen)){
       pendingPage=screen;web.loadUrl(GROUP_URL);
      }
     }
    }
    return true;
   }
   public void onPageFinished(WebView w,String url){
    if(GROUP_URL.equals(url)||HOME.equals(url)){
     String version="0.5.5";
     try{version=getPackageManager().getPackageInfo(getPackageName(),0).versionName;}catch(Exception ignored){}
     String screen=HOME.equals(url)?"calendar":pendingPage;
     w.evaluateJavascript("if(window.setAndroidApp)window.setAndroidApp("+org.json.JSONObject.quote(version)+");if(window.showPage)window.showPage("+org.json.JSONObject.quote(screen)+");",null);
     pendingPage="home";
    }
   }
   public WebResourceResponse shouldInterceptRequest(WebView w,WebResourceRequest r){
    if((HOME+"tva-fit-icon.png").equals(r.getUrl().toString()))try{return new WebResourceResponse("image/png",null,getAssets().open("tva-fit-icon.png"));}catch(IOException e){throw new IllegalStateException(e);}
    if(HOME.equals(r.getUrl().toString()))try{return new WebResourceResponse("text/html","UTF-8",getAssets().open("index.html"));}catch(IOException e){throw new IllegalStateException(e);}
    return null;
   }
  });
  web.setWebChromeClient(new WebChromeClient(){
   public boolean onShowFileChooser(WebView w,ValueCallback<Uri[]> cb,FileChooserParams params){
    if(pending!=null)pending.onReceiveValue(null);
    pending=cb;
    Intent picker=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
    picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
    String[] types=params.getAcceptTypes();
    boolean pdf=false;
    if(types!=null)for(String type:types)if(type.contains("pdf"))pdf=true;
    if(pdf){picker.setType("*/*");picker.putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"image/jpeg","image/png","application/pdf"});}
    else picker.setType("image/*");
    startActivityForResult(picker,10);
    return true;
   }
  });
  setContentView(root);web.loadUrl(GROUP_URL);
  if(state==null)updater.check(false);
 }
 protected void onActivityResult(int code,int result,Intent data){
  super.onActivityResult(code,result,data);
  if(code==AppUpdater.INSTALL_PERMISSION_REQUEST){updater.onInstallPermissionResult();return;}
  if(code==10&&pending!=null){
   java.util.ArrayList<Uri> selected=new java.util.ArrayList<>();
   if(result==RESULT_OK&&data!=null){
    android.content.ClipData clip=data.getClipData();
    if(clip!=null){
     for(int i=0;i<clip.getItemCount();i++){
      Uri uri=clip.getItemAt(i).getUri();
      if(uri!=null&&"content".equals(uri.getScheme()))selected.add(uri);
     }
    }else{
     Uri uri=data.getData();
     if(uri!=null&&"content".equals(uri.getScheme()))selected.add(uri);
    }
   }
   pending.onReceiveValue(selected.isEmpty()?null:selected.toArray(new Uri[0]));pending=null;
  }
 }
 @Override protected void onDestroy(){if(updater!=null)updater.close();super.onDestroy();}
 @Override public void onBackPressed(){
  if(HOME.equals(web.getUrl())){pendingPage="profile";web.loadUrl(GROUP_URL);return;}
  web.evaluateJavascript("(typeof currentPage!=='undefined'&&currentPage!=='home')",result->{
   if("true".equals(result))web.evaluateJavascript("window.showPage('home')",null);
   else MainActivity.super.onBackPressed();
  });
 }
}
